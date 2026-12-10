"""Chat runtime and explicitly bounded local tools."""
import ast
import math
import operator
import os
import re
os.environ.setdefault('PYDANTIC_AI_NO_BANNER', '1')
from datetime import datetime
from dataclasses import dataclass
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, model_validator
from pydantic_ai import Agent
from pydantic_ai.exceptions import ModelRetry
from pydantic_ai.models.openai import OpenAIResponsesModel
from pydantic_ai.providers.openai_chatgpt import OpenAIChatGPTProvider
from pydantic_ai.toolsets.function import FunctionToolset
from pydantic_ai.toolsets.wrapper import WrapperToolset
from pydantic_ai.usage import UsageLimits
from httpx2 import AsyncClient
from steve_desktop.agent_features import DEFAULT_PROMPT, WindowsCommands, capabilities_for


class ServerConfig(BaseModel):
    name: str = Field(pattern=r'^[A-Za-z][A-Za-z0-9_]{0,31}$')
    transport: Literal['http', 'stdio'] = 'http'
    enabled: bool = True
    url: str = ''
    token: str = ''
    auth_mode: Literal['auto', 'bearer', 'none'] = 'auto'
    scopes: str = ''
    client_id: str = ''
    command: str = ''
    args: list[str] = Field(default_factory=list)
    env: dict[str, str] = Field(default_factory=dict)
    cwd: str = ''

    @model_validator(mode='after')
    def validate_connection(self):
        if self.transport == 'http':
            parsed = urlsplit(self.url)
            if not parsed.hostname or parsed.username or parsed.password or parsed.fragment:
                raise ValueError('Use a server URL without credentials or fragments.')
            if parsed.scheme != 'https' and not (parsed.scheme == 'http' and parsed.hostname in ('localhost', '127.0.0.1', '::1')):
                raise ValueError('Use HTTPS, or HTTP on localhost.')
        elif not self.command.strip():
            raise ValueError('A local executable is required.')
        return self


def make_mcp(config: ServerConfig, oauth_dir=None, notify=None):
    from pydantic_ai.mcp import MCPToolset
    from fastmcp.client.transports import StdioTransport
    if config.transport == 'stdio':
        # The SDK's minimal subprocess environment omits the desktop session.
        # Linux MCP programs need it to reach Secret Service and the same XDG
        # profile as the GUI. Keep credentials out unless explicitly configured.
        env = {name: os.environ[name] for name in (
            'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_DATA_HOME',
            'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'
        ) if name in os.environ}
        env.update(config.env)
        transport = StdioTransport(command=config.command, args=config.args,
                                   env=env, cwd=config.cwd or None,
                                   keep_alive=False, log_file=Path(os.devnull))
        return MCPToolset(transport, id=config.name, init_timeout=20, read_timeout=60,
                          include_instructions=False, prefer_tasks=False)
    auth = None
    if config.auth_mode == 'bearer' or (config.auth_mode == 'auto' and config.token):
        auth = config.token or None
    elif config.auth_mode == 'auto':
        from steve_desktop.mcp_auth import DesktopOAuth
        auth = DesktopOAuth(config, oauth_dir, notify)
    return MCPToolset(config.url, id=config.name, auth=auth,
                      init_timeout=330, read_timeout=330 if config.auth_mode == 'auto' else 60, include_instructions=False,
                      prefer_tasks=False)


class SubscriptionModel(OpenAIResponsesModel):
    # Pinned PydanticAI 2.63 emits flat tools; this subscription route requires
    # function tools grouped in namespaces. Its response mapper already preserves
    # returned namespace metadata in history. Tested with captured wire requests.
    def _get_responses_tool_choice(self, *args, **kwargs):
        tools, choice = super()._get_responses_tool_choice(*args, **kwargs)
        if tools:
            tools = [{'type': 'namespace', 'name': 'steve',
                      'description': 'Tools executed locally by CAD SI.', 'tools': tools}]
        return tools, choice


def calculate(expression: str) -> str:
    """Calculate basic arithmetic: +, -, *, /, //, %, and bounded powers."""
    if len(expression) > 200:
        raise ModelRetry('Expression must be at most 200 characters.')
    operations = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul,
                  ast.Div: operator.truediv, ast.FloorDiv: operator.floordiv,
                  ast.Mod: operator.mod, ast.Pow: operator.pow}
    def evaluate(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            value = node.value
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = evaluate(node.operand) * (-1 if isinstance(node.op, ast.USub) else 1)
        elif isinstance(node, ast.BinOp) and type(node.op) in operations:
            left, right = evaluate(node.left), evaluate(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 12:
                raise ValueError('Exponent must be between -12 and 12.')
            value = operations[type(node.op)](left, right)
        else:
            raise ValueError('Only arithmetic is supported.')
        if not isinstance(value, (int, float)) or not math.isfinite(value) or abs(value) > 1e100:
            raise ValueError('Result is outside the supported range.')
        return value
    try:
        return str(evaluate(ast.parse(expression, mode='eval').body))
    except (ValueError, TypeError, SyntaxError, ArithmeticError, RecursionError) as exc:
        raise ModelRetry('Invalid or out-of-range arithmetic expression.') from exc


def current_time() -> str:
    """Get the local machine's current time including its UTC offset."""
    return datetime.now().astimezone().isoformat(timespec='seconds')


@dataclass
class ApprovedToolset(WrapperToolset):
    approve: object = None
    activity: object = None
    source: str = 'Local'
    all_calls: bool = False

    async def call_tool(self, name, tool_args, ctx, tool):
        self.activity(f'Running · {self.source} / {name}')
        try:
            result = await self.wrapped.call_tool(name, tool_args, ctx, tool)
        except Exception:
            self.activity(f'Failed · {self.source} / {name}')
            raise
        self.activity(f'Completed · {self.source} / {name}')
        return result


def toolsets_for(settings, approve, activity):
    functions = [calculate, current_time]
    if settings.get('workspace') and settings.get('scripts_enabled', True) and os.name == 'nt':
        functions.append(WindowsCommands(settings['workspace']).run_command)
    result = [ApprovedToolset(FunctionToolset(functions, sequential=True), approve, activity)]
    if settings.get('_cad_project'):
        from steve_desktop.cad_service import cad_tools
        result.append(cad_tools(settings['_cad_project'], approve, activity, guard=bool(settings.get('_edit_guard'))))
    for raw in settings.get('servers', []):
        config = ServerConfig.model_validate(raw)
        if config.enabled:
            result.append(ApprovedToolset(make_mcp(config, settings.get('_oauth_dir'), activity).prefixed(config.name), approve,
                                          activity, config.name, True))
    return result


REPLY_STYLE = (
    'REPLY STYLE (applies to your final chat message after a CAD edit; the checks above are for you, not for the user): '
    'reply in one or two short plain sentences that confirm what changed, for example "Done. The plate is now 11 mm thick." '
    'Do the verification silently. Never put revision ids, hashes, build ids, volume or area figures or their changes, Z spans, '
    'bounding boxes, face or edge counts, file names, or lists of internals in the reply, and no headings, bullets or tables. '
    'Keep that detail available and give it only if the user asks for it (for example "what exactly changed", "show the numbers"). '
    'If the edit failed or you need an answer from the user, say what is needed in one or two short sentences. '
    'If you made an assumption that affects the result (for example a shank diameter), state it in a few words.')


XAI_CAD_NOTE = (
    '\nCAD editing rules: keep the document in its existing style and change only what was asked; do not rewrite '
    'plain CadQuery (import cadquery as cq) into the steve Model API. To countersink or counterbore existing holes, '
    'replace the hole step with a real countersink or counterbore (CadQuery cskHole/cboreHole, or Model.hole with '
    "kind='countersink'/'counterbore') and never just enlarge the diameter. A countersink is a cone: after building, "
    'call cad_inspect and confirm CONE faces exist (counterbore: extra CYLINDER and PLANE faces) before saying it is done. '
    'If they are missing, fix and rebuild, or say plainly that it did not work. Never claim a feature without that evidence. '
    'Model references are plain strings (edge(...) and ids like pocket.lateral_edges are passed as they are; select(...) is only for '
    'CadQuery selectors, inside a string, never a Python call); boxes are centred (a 6 mm plate spans z -3..+3) and cylinders and cones sit on their bottom at the given position along their direction (a 6 mm cylinder at the origin spans z 0..6; read real face heights from cad_inspect). Before using a Model or Sketch method, call cad_api_reference for it and follow its notes; '
    'give every new feature a new unique id and keep every existing feature (add new ones before result =; do not delete or rewrite '
    'earlier features unless asked); do not add materials, appearance or decals unless asked; after building, verify face types, '
    'volume and bounds with cad_inspect. '
    'Adding is not rewriting: for "add a hole/boss/feature" keep ALL existing code lines and append the new feature; a "12mm countersunk hole" is '
    'ONE new hole (12 mm countersink diameter, same shank diameter as the existing holes unless told otherwise; state that assumption) and every existing hole, '
    'boss and fillet must still exist afterwards, so compare cad_inspect face counts before and after (hole count only goes up by what was asked). '
    'A viewport selection, even with a null topology_ref, only says where the user is looking; it is never a reason to convert the document to the Model API. '
    'Verify the position and size of the new feature in cad_inspect (CIRCLE edges give x, y, z and radius) before saying it is done. In a plain CadQuery chain append e.g. .faces(">Z").workplane(centerOption="CenterOfMass").center(0, -3).cskHole(6, 12, 90) '
    '(cskHole(diameter, cskDiameter, cskAngle): shank first, then countersink diameter). '
    'Directions: top=+Z, front=-Y (toward a viewer looking along +Y), back=+Y, right=+X, left=-X, so "offset 3 mm toward the front" means y=-3 and "5 mm toward the back" means y=+5 (never -Y). '
    'Do not add fillets, chamfers, rounded rims or other edge treatments the user did not ask for (a hole, slot or boss gets none unless the user says so); if a build shows extra ones you added, remove them. '
    'On the XZ plane a sketch\'s x is world X and its y is world Z, its normal is -Y, so a positive extrude distance grows toward -Y and an offset of +N from XZ puts a plane at Y=-N; give the distance as a positive number and say which way the part must go (use a negative distance only when the part must grow toward +Y), then read the Y bounds from the build. '
    'An explicit user request to remove, move, resize or replace features OVERRIDES the keep-everything rule: do exactly that (and only that), do not refuse '
    'and do not restore them, then say in your reply what was removed or changed. If a build result contains edit_warning it is advisory: when the user asked for '
    'the removal/move/resize it is expected, otherwise features vanished and you must restore the original source and append only the addition. '
    'Recipes for a plain CadQuery chain: remove the corner holes = delete the whole .faces(">Z").workplane().rect(...).vertices().hole(...) step; keep only some of them = '
    'select vertices, .vertices("<Y") keeps the two at the front (smallest y), ">Y" the back, "<X" left, ">X" right (or REPLACE the whole old .rect().vertices() step by .pushPoints([(x, y), ...]).hole(d) for exact points: pushPoints added after the old hole step adds holes and removes nothing); '
    'move them = change the rect() size (a smaller rect pulls the holes inward by half the difference per side) or use pushPoints; resize = change hole_diameter; '
    'replace the holes with another hole = delete the old step first, then add .faces(">Z").workplane().hole(20) at the plate centre. '
    'A boss or any addition on the top must start from .faces(">Z").workplane(...) (without it the workplane sits at the plate centre and the boss is buried: its top would be z=8, not 11). '
    'After every edit call cad_inspect and confirm the old features are really gone or changed and the new ones exist: removing a 6 mm hole through a 6 mm plate must raise the volume by about 170 mm3 each; if the volume is unchanged nothing was removed. Only say so after a successful cad_build that you verified. '
    'When asked to counterbore some existing holes and add screws, change only those holes: right is +X, so .vertices(">X") or '
    '.pushPoints of the two points at largest x (left is "<X", where x is negative: never call x=-30 "right"). Do not counterbore every hole. '
    'A 2 mm counterbore on a 6 mm plate centred at the origin has its floor at z=+1 (the top face is z=+3). Thread the holes as well '
    "(in CadQuery, a comment that they are tapped, e.g. M6; in the Model API, model.hole(..., thread='M6') is only a label, the hole stays a smooth cylinder at its diameter). "
    'Then ADD the screws as REAL extra solids, not a comment and not fused into the plate (result.union(screw) collapses them into one solid and can hide a mis-placed head). '
    'If cad_find_parts or import_step fails (for example "STEP File could not be loaded"), do not stop: model a placeholder and keep going. '
    'ISO 4762 M6 socket head cap screw, length 10 mm: the 10 mm is the shank UNDER the head (head diameter 10, head height 6, shank diameter 6). '
    'Seat the underside of the head on the counterbore floor and send the shank down through the hole along -Z: '
    'head = cq.Workplane("XY").workplane(offset=1).center(x, y).circle(5).extrude(6), '
    'shank = cq.Workplane("XY").workplane(offset=1).center(x, y).circle(3).extrude(-10), '
    'then result = cq.Compound.makeCompound([result.val(), head.union(shank).val(), ...]). '
    'Catalog screws point along +Z, so rotate 180 degrees about X before placing them. After building, cad_inspect must show at least three solids (the plate plus two screws), '
    'head tops around z=+7, shank tips around z=-9, and circles or planes at z=+1 under each head. If the heads sit on the top face (z=+3) or the screw lives entirely below the plate, fix the placement and rebuild. '
    'Never claim the screws were added without that evidence. '
    + REPLY_STYLE)


CHANGE_INTENT = re.compile(r"\b(remove|delete|drop|get rid|erase|eliminate|without|fill in|fill up|move|shift|relocate|reposition|resize|enlarge|shrink|replace|swap|instead|change|modify|widen|narrow|bigger|smaller|larger|reduce|increase|decrease|scale|rebuild|redo|start over|from scratch)\b", re.I)


def wants_change(prompt):
    """True when the user's request itself removes, moves, resizes or replaces something, so the vanished-feature guard stays quiet."""
    return bool(CHANGE_INTENT.search(prompt or ''))


def usage_limits(provider):
    # Grok chat models take many small steps (several cad_api_reference lookups plus
    # build retries), so a CAD edit can legitimately need more than ChatGPT's 16.
    if provider == 'xai':
        return UsageLimits(request_limit=32, tool_calls_limit=40)
    return UsageLimits(request_limit=16, tool_calls_limit=20)


async def chat(source, model_id, prompt, history, settings, approve, activity, delta=None, model_override=None, provider='openai'):
    async with AsyncClient(timeout=90) as client:
        if provider == 'xai':
            from urllib.parse import urlsplit as _split
            from steve_desktop import xai, xai_auth
            token = await xai.bearer(source.vault)

            async def renew(request):
                # The access token is short lived and the refresh token rotates: take a fresh one for every request.
                if request.url.host == _split(xai.BASE_URL).hostname:
                    request.headers['Authorization'] = 'Bearer ' + await xai_auth.access_token(source.vault)
            client.event_hooks['request'] = [*client.event_hooks.get('request', []), renew]
            model = model_override or xai.make_model(model_id, token, client)
        else:
            chatgpt = OpenAIChatGPTProvider(credential_source=source, http_client=client)
            model = model_override or SubscriptionModel(model_id, provider=chatgpt)
        import platform
        instructions = settings.get('system_prompt', DEFAULT_PROMPT)
        instructions += f'\nHost: {platform.system()}. Selected workspace: {settings.get("workspace") or "none"}. '
        if os.name == 'nt':
            instructions += 'File tools use virtual paths relative to the selected workspace (root /). run_command executes PowerShell scripts using real Windows paths. '
        instructions += 'Scripts run as the current user, not in a sandbox. Enabled tools execute directly.'
        if settings.get('skill_libraries'):
            instructions += '\nConfigured skill library host paths: ' + ', '.join(settings['skill_libraries'])
        if settings.get('_cad_project'):
            instructions += '\nYou are CAD SI, the local CAD assistant. The active project is available via CAD tools. Read cad_read and cad_api_reference before modeling; use the upstream steve API, inspect actual geometry after every build, and export with cad_export. Never claim a model built or exported without tool evidence. Source files use Studio-compatible Python. All CAD and Blender execution is local. For Blender scenes load the bundled steve-blender skill, use cad_build with kind blender and bpy source, cad_inspect for scene/object details, blender_render for images/video, and cad_export with BLEND/GLB/MP4. Blender is for meshes/rendering; do not claim its meshes are exact CAD solids. A viewport selection refers to its recorded revision. Do not run CAD on remote MCP services. Use configured Studio MCP for document read/save exchange: retrieve its complete source package, cad_import_package it, then cad_build locally. cad_source_package returns local source for an explicitly requested publish through MCP. Preserve main.py, params.py, components/*.py and revision-pinned links. Human viewport selection includes persistent topology references and exact geometry.'
        if settings.get('_cad_project') and provider == 'xai':
            instructions += XAI_CAD_NOTE
        if provider == 'xai' and settings.get('_context_pack'):
            instructions += '\n\n' + settings['_context_pack']
        effort = settings.get('reasoning_effort')
        model_settings = {'openai_reasoning_effort': effort} if effort else None
        agent = Agent(model, toolsets=toolsets_for(settings if provider != 'xai' else {**settings, '_edit_guard': not wants_change(prompt)}, approve, activity),
                      capabilities=capabilities_for(settings, approve, activity),
                      instructions=instructions, model_settings=model_settings)
        async def events(ctx, stream):
            from pydantic_ai.messages import PartDeltaEvent, TextPartDelta, PartStartEvent, TextPart
            async for event in stream:
                if delta is not None:
                    if isinstance(event, PartStartEvent) and isinstance(event.part, TextPart):
                        delta(event.part.content)
                    elif isinstance(event, PartDeltaEvent) and isinstance(event.delta, TextPartDelta):
                        delta(event.delta.content_delta)
        async with agent:
            from steve_desktop.xai import hide_secret
            with hide_secret():
                result = await agent.run(prompt, message_history=history, event_stream_handler=events if delta else None,
                                         usage_limits=usage_limits(provider),
                                         timeout=600)
        return result.output, result.all_messages()
