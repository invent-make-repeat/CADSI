"""Transactional local CAD projects, shared by the desktop and CADSI's tools."""

from steve_desktop.paths import RESOURCE_ROOT
import asyncio
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time
import uuid
from datetime import datetime, timezone
from steve_desktop.cad_document import validate, bracket, FORMAT_HELP, change_parameters, source_model

_locks = {}
_locks_guard = threading.Lock()


def rename_when_released(source, destination, attempts=50):
    """Rename a just-built folder. Windows refuses (WinError 32) while a worker or a virus scanner still holds a file
    in it open, and those handles go a moment later."""
    for attempt in range(attempts):
        try:
            return Path(source).rename(destination)
        except PermissionError:
            if attempt == attempts - 1:
                raise
            time.sleep(.05)


def atomic_json(path, value):
    path = Path(path)
    temp = path.with_name(path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temp.open('w', encoding='utf-8') as stream:
            # One json.dumps then write: same bytes as json.dump, about 23% faster
            # for a large catalog because json.dump with indent streams many small writes.
            stream.write(json.dumps(value, indent=2, ensure_ascii=False))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


class CadProject:
    def __init__(self, folder):
        self.folder = Path(folder).resolve()
        self.path = self.folder / 'project.steve'
        self.cache_folder = self.folder / '.cache' / 'components'
        with _locks_guard:
            self.lock = _locks.setdefault(str(self.folder).casefold(), threading.RLock())

    @classmethod
    def create(cls, folder, name='Untitled design', classification=None):
        project = cls(folder)
        project.folder.mkdir(parents=True, exist_ok=True)
        if project.path.exists():
            raise ValueError('This folder already contains a CAD SI project.')
        (project.folder / 'revisions').mkdir(exist_ok=True)
        from steve_desktop.doc_class import LEVELS, PENDING
        # A new model is pending until the person chooses, unless they already did (File > New) and this is the first save.
        level = classification if classification in (*LEVELS, PENDING) else PENDING
        atomic_json(project.path, {'schema': 1, 'name': name, 'revisions': [], 'cursor': -1, 'classification': level})
        return project

    def classification(self):
        from steve_desktop.doc_class import describe
        with self.lock:
            return describe(self.state())

    def set_classification(self, level):
        from steve_desktop.doc_class import write_class
        with self.lock:
            write_class(self.path, level)
            return self.classification()

    def state(self):
        state = json.loads(self.path.read_text(encoding='utf-8'))
        if state.get('schema') != 1:
            raise ValueError('Unsupported CAD SI project version.')
        return state

    def current(self):
        state = self.state()
        return state['revisions'][state['cursor']] if state['cursor'] >= 0 else None

    def revision_folder(self, revision):
        if not isinstance(revision, str) or len(revision) != 12 or any(c not in '0123456789abcdef' for c in revision):
            raise ValueError('Invalid revision id.')
        folder = self.folder / 'revisions' / revision
        if folder.is_symlink() or not folder.resolve().is_relative_to(self.folder):
            raise ValueError('Revision path leaves the project.')
        return folder

    def read(self):
        with self.lock:
            revision = self.current()
            if not revision:
                return {'revision': None, 'document': None, 'format': FORMAT_HELP}
            return {'revision': revision['id'], 'document': json.loads((self.revision_folder(revision['id']) / 'document.json').read_text(encoding='utf-8')),
                    'format': FORMAT_HELP}

    def geometry(self):
        with self.lock:
            revision = self.current()
            if not revision:
                return None
            data = json.loads((self.revision_folder(revision['id']) / 'geometry.json').read_text(encoding='utf-8'))
            data['revision'] = revision['id']
            return data

    def run_kernel(self, args, cancel=None):
        from steve_desktop.cad_worker import WORKER
        if args[0] in ('build', 'derive', 'export'):
            args = [*args, self.cache_folder]
        self.last_kernel_report = WORKER.execute(args, cancel)

    def build(self, document, expected_revision=None, message='Model updated', cancel=None):
        document = copy.deepcopy(validate(document))
        with self.lock:
            current = self.current()
            actual = current['id'] if current else None
            if expected_revision != actual:
                raise ValueError('The model changed since you read it. Read the current revision before editing.')
            revision = uuid.uuid4().hex[:12]
            staging = self.folder / ('build-' + revision)
            staging.mkdir()
            try:
                atomic_json(staging / 'document.json', document)
                self.run_kernel(['build', staging], cancel)
                if cancel and cancel.is_set():
                    raise ValueError('Build cancelled.')
                state = self.state()
                # Retain abandoned redo revisions in the history list; parent links preserve provenance.
                entry = {'id': revision, 'parent': actual, 'message': message[:200],
                         'time': datetime.now(timezone.utc).isoformat(), 'name': document['name']}
                destination = self.revision_folder(revision)
                rename_when_released(staging, destination)
                state['revisions'].append(entry)
                state['cursor'] = len(state['revisions']) - 1
                state['name'] = document['name']
                atomic_json(self.path, state)
                (self.folder / 'draft.json').unlink(missing_ok=True)
                return self.inspect()
            finally:
                if staging.exists():
                    shutil.rmtree(staging)

    def inspect(self, entity=None, expected_revision=None):
        with self.lock:
            geometry = self.geometry()
            if geometry is None:
                return {'revision': None, 'status': 'No built model'}
            if expected_revision and expected_revision != geometry['revision']:
                raise ValueError('Selection belongs to an older build. Select the geometry again.')
            if entity:
                item = next((x for x in geometry['faces'] + geometry['edges'] if x['id'] == entity or x.get('reference') == entity), None)
                if item is None:
                    raise ValueError('Unknown topology id.')
                return {'revision': geometry['revision'], 'units': 'mm', **{k: v for k, v in item.items() if k not in ('vertices', 'triangles', 'points')}}
            result = {k: v for k, v in geometry.items() if k not in ('faces', 'edges')}
            result['faces'] = [{k: v for k, v in f.items() if k not in ('vertices', 'triangles')} for f in geometry['faces']]
            result['edges'] = [{k: v for k, v in e.items() if k != 'points'} for e in geometry['edges']]
            selection_path = self.folder / 'selection.json'
            if selection_path.exists():
                selection = json.loads(selection_path.read_text(encoding='utf-8'))
                if selection.get('revision') == geometry['revision']:
                    result['selection'] = selection
            return result

    def parameters(self, values, expected_revision, cancel=None):
        snapshot = self.read()
        if not snapshot['document']:
            raise ValueError('Create a model first.')
        doc = change_parameters(snapshot['document'], values)
        return self.build(doc, expected_revision, 'Parameters: ' + ', '.join(values), cancel)

    def restore(self, revision):
        with self.lock:
            state = self.state()
            index = next((i for i, item in enumerate(state['revisions']) if item['id'] == revision), None)
            if index is None:
                raise ValueError('Revision not found.')
            state['cursor'] = index
            state['name'] = state['revisions'][index]['name']
            atomic_json(self.path, state)
            return self.inspect()

    def undo(self):
        current = self.current()
        if current and current.get('parent'):
            return self.restore(current['parent'])
        raise ValueError('No earlier revision.')

    def redo(self):
        current = self.current()
        candidates = [r for r in self.state()['revisions'] if r.get('parent') == (current or {}).get('id')]
        if candidates:
            return self.restore(candidates[-1]['id'])
        raise ValueError('No later revision.')

    def export(self, kind='STEP', expected_revision=None, cancel=None):
        kind = kind.upper()
        if kind not in ('STEP', 'STL', '3MF'):
            raise ValueError('Choose STEP, STL or 3MF.')
        with self.lock:
            current = self.current()
            if not current or expected_revision != current['id']:
                raise ValueError('Read the current revision before exporting.')
            target = self.folder / 'exports'
            target.mkdir(exist_ok=True)
            filename = f'model-{current["id"]}.{kind.lower()}'
            path = target / filename
            temporary = target / ('pending-' + filename)
            try:
                self.run_kernel(['export', self.revision_folder(current['id']), temporary, kind], cancel)
                os.replace(temporary, path)
            finally:
                temporary.unlink(missing_ok=True)
            return {'revision': current['id'], 'format': kind, 'path': str(path), 'bytes': path.stat().st_size}


BUILD_ERROR_HINT = ('Do not guess. If the error names an API call or argument, look up its exact signature with '
                    'cad_api_reference (class_name and method) before the next cad_build.')


HOLE_NOTES = (
    "Model.hole kind is 'simple' (default), 'counterbore' or 'countersink'; any other value is silently a plain hole. "
    "csk_diameter/csk_angle only take effect with kind='countersink' and cbore_diameter/cbore_depth only with kind='counterbore'. "
    "A countersink is a cone: its faces are named {id}.csk(i) and are of type CONE in cad_inspect; counterbore faces are {id}.cbore(i). "
    "Example: model.hole('h1', on='plate.top', points=[(-30, -15), (30, 15)], diameter=6, kind='countersink', csk_diameter=12, csk_angle=90). "
    "In plain CadQuery documents (import cadquery as cq) use .cskHole(diameter, cskDiameter, cskAngle) for a countersink "
    "and .cboreHole(diameter, cboreDiameter, cboreDepth) for a counterbore, on the selected points. Model.hole(..., thread='M6') is only a label for hole tables; the hole stays a smooth cylinder at diameter (use the tap-drill size if you are modelling a tapped hole). For a real thread add model.thread after the hole (see THREADS).")
THREAD_NOTES = (
    "THREADS: model.thread(id, 'M5', on='<hole or shaft cylinder face>') cuts a real ISO metric thread (60 deg, flat roots): a hole at the tap-drill "
    "(minor) diameter D - 1.0825*P gets an internal thread, a shaft at the major diameter an external one; on= also gives the axis, start and "
    "length. Without on= give at=(axis point where it starts), direction=, length= and internal=True|False: model.cylinder('bore', radius=2.067, "
    "height=6, at=(0, 0, -5), op='cut'); model.thread('m5', 'M5', at=(0, 0, -4.1), length=3.7, internal=True). Coarse pitch by default; fine as "
    "'M8x1' or pitch=. modeled=False is a cosmetic thread (no geometry, recorded for drawings). Expect a small volume drop (an M5 x 3.7 mm "
    "internal thread removes about 8.4 mm3) and BSPLINE thread faces; read both from the build. "
    "HELICES: model.helix(id, pitch=, height= or turns=, radius=, at=, direction=, lefthand=, taper=) is a path curve with no body; it names "
    "planes '<id>.start' (across the curve at its start, for a sweep profile) and '<id>.section' (through the axis). A coil spring or split ring: "
    "model.helix('coil', pitch=0.9, height=1.6, radius=8.95); with model.sketch('w', on='coil.start') as s: s.circle('c', (0, 0), 0.45); "
    "model.sweep('ring', 'w', 'coil'). model.curve(id, [(x, y, z), ...], kind='spline'|'polyline') is a general 3D path, swept the same way "
    "(profile sketched on '<id>.start'). Never fake a thread or a helix with stacked rings or a flat torus.")


REF_NOTES = (
    "References are plain STRINGS, never Python calls. Box faces: '<id>.top' (+Z), '.bottom', '.front' (+X), '.back' (-X), "
    "'.left' (-Y), '.right' (+Y); cylinder '<id>.side/.top/.bottom'; extrude '<id>.end', '<id>.side_faces', '<id>.lateral_edges' "
    "(the edges along its sides: use them for pocket or boss corners); hole walls '<hole_id>.wall(i)'; the edge between two faces "
    "'edge(plate.top|plate.front)' or 'edge(plate.top|h1.wall(0))'. A CadQuery selector goes inside a string as select(edges, '<sel>') "
    "or select(faces, '<sel>'): '>Z' highest, '<Z' lowest, '|Z' parallel to Z, '#Z' perpendicular to Z (the vertical side faces), "
    "'%LINE', '%CIRCLE', '%PLANE', '%CYLINDER', combined with and/or/not. select() is not a Python function. "
    "References like 'edge(...)', 'pocket.lateral_edges' or 'plate.top' are passed DIRECTLY (or in a list), never wrapped in select(); "
    "only CadQuery selectors use select(). A hole feature with several points has walls '<hole_id>.wall(0)', '.wall(1)', ... one per point. "
    "Examples: model.fillet('f1', \"select(edges, '>Z and %LINE')\", 2); model.chamfer('c1', \"select(edges, '<Z and %LINE')\", 1); "
    "pocket corners: model.fillet('pf', 'pocket.lateral_edges', 1); chamfer the top edge of each new hole 'ch': "
    "model.chamfer('cc', [f'edge(plate.top|ch.wall({i}))' for i in range(4)], 0.5). An edge reference or selector that matches nothing may "
    "silently change nothing, so always confirm with cad_inspect (new CONE or TORUS faces, volume change).")
DIRECTION_NOTES = (
    "Directions: top=+Z, bottom=-Z, front=-Y (the side facing a viewer who looks along +Y), back=+Y, right=+X, left=-X. 'Offset 3 mm toward the front' "
    "from the centre is y=-3; toward the back is y=+3 (never -Y). Do not infer directions from a box's face names: box '.front' is +X and '.left' is -Y (OCCT names). ")
PRIM_NOTES = (
    "Primitives are centred: box(centered=True) is centred on `at`, so a 6 mm plate at the origin spans z=-3..+3 and its top face "
    "is z=+3. cylinder/cone `at` is the BASE centre; sphere/torus `at` is the centre. To build on a part read the z of its top from cad_inspect "
    "(bounds, or a face's center) and use it, e.g. at=(0, 0, 3) on a centred 6 mm plate; never assume the part starts at z=0. "
    "Or take it from the face: c = model.faces('plate.top')[0].Center(); model.sphere('dome', 8, at=(c.x, c.y, c.z), op='join'). Primitives take op='join' or op='cut': model.sphere('dimple', 4, at=(0, 0, 3), op='cut') "
    "cuts a dimple. To move a whole part together with its holes and other features use model.move('m', 'plate', translate=(25, 0, 10)); do not change the box at=, because hole points are in the world XY frame, not relative to the plate. wedge(id, dx, dy, dz, xmin, zmin, xmax, zmax): the block narrows along Y to a top face spanning xmin..xmax, zmin..zmax; "
    "xmin=0,xmax=dx,zmin=0,zmax=dz is just a box. A ramp that tapers to a sharp edge is model.wedge('ramp', 40, 15, 20, xmin=0, zmin=0, xmax=40, zmax=0) (volume = half the block). "
    "combine() removes its tool bodies unless keep_tools=True (a kept tool stays as a second solid).")
FLOW_NOTES = (
    "Sketches: with model.sketch('s', on='XY' | 'XZ' | 'YZ' | 'plate.top') as s: ... Coordinates are (x, y) on 'XY', (x, z) on 'XZ', "
    "(y, z) on 'YZ'. model.extrude(id, 'sketch_id', distance, op='cut'): on a face sketch a NEGATIVE distance cuts into the part "
    "(pocket). revolve needs the profile on one side of the axis: sketch on 'XZ' with x>=0, model.revolve('r', 's', axis='Z'). "
    "sweep: a closed profile sketch at the start of the path, e.g. a path sketch on 'XZ' with s.polyline('p', [(0, 0), (50, 0), (50, 30)], "
    "closed=False) (a path that must climb in Z has to be sketched on 'XZ'; on 'XY' the second number is Y, not Z) and a circle profile sketch on 'YZ': model.sweep('pipe', 'prof', 'path'). thicken: model.thicken('t', 'plate.top', 2) grows the face along its normal (side='out' default; 'both' grows both ways). "
    "loft: every section sketch must sit at its own height: model.plane('p2', on='XY', offset=30) then model.sketch('s2', on='p2') (sketches left "
    "on the same plane are coplanar and the loft is empty); model.loft('l', ['s1', 's2']). A solid revolve profile must touch the axis: "
    "a frustum with bottom radius 15, top radius 8, height 40 is s.polyline('t', [(0, 0), (15, 0), (8, 40), (0, 40)], closed=True) on 'XZ' "
    "(a profile that does not reach x=0 revolves into a hollow ring).")
PATTERN_NOTES = (
    "Patterns repeat the features you list: create ONE feature with a NEW unique id, then pattern only that id: "
    "model.hole('ring_hole', on='plate.top', points=[(16, 0)], diameter=4); model.circular_pattern('ring', axis='Z', count=6, "
    "features=['ring_hole']). The original counts as the first. point_pattern with absolute=True: the first point is where the "
    "feature already is: hole 'p1' at (-10, -5), then points=[(-10, -5), (0, 5), (10, -5), (20, 5)], features=['p1'], absolute=True. "
    "mirror: model.mirror('m', 'YZ', features=['boss']). Ids must be new, unique, lowercase letters/digits/underscores; never reuse an id "
    "already in the document (cad_read shows them).")
SPLIT_NOTES = (
    "split leaves bodies '<id>_1' and '<id>_2', and a bare split fails to build ('No mesh of the model could be described'). "
    "Follow it with a move of one piece (zero is fine): model.split('halves', 'plate', 'YZ'); "
    "model.move('keep', ['halves_2'], translate=(0, 0, 0)).")
SKETCH_NOTES = (
    "Sketch methods: rect(id, corner1, corner2); center_rect(id, center, width, height); circle(id, center, radius); "
    "slot(id, start, end, radius) where radius is HALF the width and the overall length is the distance between the centres plus "
    "2*radius (a 40 x 10 slot: slot('o', (-15, 0), (15, 0), 5)); polygon(id, center, radius, sides, inscribed=True) where radius is "
    "centre-to-corner, and with inscribed=False it is centre-to-FLAT (a hexagon 20 mm across flats: polygon('h', (0, 0), 10, 6, "
    "inscribed=False)); polyline(id, points, closed=True|False). There is no close() or rectangle().")
METHOD_NOTES = {
    'hole': HOLE_NOTES,
    'fillet': REF_NOTES, 'chamfer': REF_NOTES, 'shell': REF_NOTES + " Example: model.shell('s1', ['plate.top'], 1.5).",
    'draft': REF_NOTES + " Example: model.draft('d1', \"select(faces, '#Z')\", 'plate.bottom', 5).",
    'box': PRIM_NOTES, 'cylinder': PRIM_NOTES, 'sphere': PRIM_NOTES, 'cone': PRIM_NOTES, 'torus': PRIM_NOTES, 'wedge': PRIM_NOTES,
    'combine': PRIM_NOTES, 'split': SPLIT_NOTES,
    'linear_pattern': PATTERN_NOTES, 'circular_pattern': PATTERN_NOTES, 'point_pattern': PATTERN_NOTES, 'mirror': PATTERN_NOTES,
    'extrude': FLOW_NOTES, 'revolve': FLOW_NOTES, 'sweep': FLOW_NOTES + ' ' + THREAD_NOTES, 'loft': FLOW_NOTES, 'sketch': FLOW_NOTES, 'thicken': FLOW_NOTES,
    'move': "move('m', 'plate', translate=(25, 0, 10)) moves a body (id or list of ids); rotate=(axis, degrees).",
    'thread': THREAD_NOTES, 'helix': THREAD_NOTES, 'curve': THREAD_NOTES,
}
MODEL_NOTES = ' '.join([HOLE_NOTES, REF_NOTES, DIRECTION_NOTES, PRIM_NOTES, FLOW_NOTES, PATTERN_NOTES, SPLIT_NOTES, THREAD_NOTES])


def feature_faces(geometry):
    """Round faces (holes, bosses, fillets, cones, spheres, tori) as (type, x, y) so two builds can be compared."""
    faces = (geometry or {}).get('faces') or []
    return [(f['type'], f['center'][0], f['center'][1]) for f in faces if f.get('type') in ('CYLINDER', 'CONE', 'SPHERE', 'TORUS') and f.get('center')]


def vanished_features(before, after, tol=1.5):
    """Round faces present in `before` with no same-type face within `tol` mm (in x, y) in `after`."""
    left = list(feature_faces(after))
    missing = []
    for kind, x, y in feature_faces(before):
        hit = next((i for i, (k, a, b) in enumerate(left) if k == kind and abs(a - x) <= tol and abs(b - y) <= tol), None)
        if hit is None:
            missing.append((kind, round(x, 1), round(y, 1)))
        else:
            left.pop(hit)
    return missing


def edit_warning(before, after):
    missing = vanished_features(before, after)
    if not missing:
        return None
    kept = len(feature_faces(before)) - len(missing)
    if kept <= 0:
        return None  # nothing survived: a wholesale replacement of the model, not an edit of it
    old, new = (before or {}).get('bounds'), (after or {}).get('bounds')
    if old and new and (abs((old[1] - old[0]) - (new[1] - new[0])) > 1 or abs((old[3] - old[2]) - (new[3] - new[2])) > 1):
        return None  # the footprint changed: a different part, not an edit of this one
    shown = ', '.join(f'{k.lower()} at x={x}, y={y}' for k, x, y in missing[:6]) + (' ...' if len(missing) > 6 else '')
    return (f'EDIT CHECK: {len(missing)} round face(s) (holes, bosses or fillets) that existed before your edit are gone: {shown}. '
            'This is advisory. If the user explicitly asked to remove, move, resize or replace exactly these features, it is expected: keep your change '
            'and state in your reply what was removed or changed. If they did not ask for that, you broke the design: go back to the original source '
            '(cad_read), keep every existing line, append only the new feature, rebuild and compare cad_inspect again. '
            'Never rewrite the document into another style.')


def model_gate(project):
    """None when Grok may use the open model, else the plain-words refusal. Read fresh on every call, so a class the
    person changes in CADSI applies to the very next tool call. See doc_class.py for the rules (no key, pending, unknown or unreadable = confidential). An unsaved new model uses the class chosen at File > New, held in the
    session (not in the CAD document, and not settable by Grok)."""
    from steve_desktop import doc_class
    server = getattr(project, 'server', None)
    if server is not None:
        identifier = server.context.get('document_id')
        saved = identifier and identifier in server.state.get('documents', {})
        if saved:
            state = doc_class.read_state(server.folder / 'documents' / identifier)
        else:
            state = doc_class.session_state(server.context)
    else:
        folder = getattr(project, 'folder', None)
        state = doc_class.read_state(folder) if folder else {doc_class.KEY: doc_class.PENDING}
    if state is not None and doc_class.allows(doc_class.document_class(state), 'connector-grok'):
        return None
    return {'error': doc_class.refusal(state), 'last_good_model_preserved': True}


def cad_tools(folder, approve, activity, guard=False):
    from functools import wraps
    from pydantic_ai.toolsets.function import FunctionToolset
    from steve_desktop.cad_live import project_for_tools
    project = project_for_tools(folder)

    def gated(function):
        """Every tool that reads, edits or exports the open model checks its class first."""
        if asyncio.iscoroutinefunction(function):
            @wraps(function)
            async def wrapper(*args, **kwargs):
                return model_gate(project) or await function(*args, **kwargs)
        else:
            @wraps(function)
            def wrapper(*args, **kwargs):
                return model_gate(project) or function(*args, **kwargs)
        return wrapper
    state = {'before': None, 'taken': False}

    async def run(name, arguments, function, *args):
        activity('Running · CAD / ' + name)
        cancel = threading.Event()
        try:
            result = await asyncio.to_thread(function, *args, cancel=cancel)
            activity('Completed · CAD / ' + name)
            return result
        except asyncio.CancelledError:
            cancel.set()
            raise
        except ValueError as exc:
            result = {'error': str(exc), 'last_good_model_preserved': True}
            if name == 'cad_build':
                result['hint'] = BUILD_ERROR_HINT
                if 'document changed' in str(exc) and hasattr(project, 'read'):
                    result['current_revision'] = project.read().get('revision')
                    result['hint'] = 'Use current_revision as expected_revision after reading the document again.'
            return result

    def cad_read() -> dict:
        """Read the active CAD document, revision and supported modeling format before editing."""
        return project.read()

    def cad_inspect(entity: str | None = None, expected_revision: str | None = None) -> dict:
        """Inspect exact built geometry, dimensions, volume, faces, edges and user's selection. IDs are revision-specific."""
        try:
            return project.inspect(entity, expected_revision)
        except ValueError as exc:
            return {'error': str(exc)}

    async def cad_build(document: dict, expected_revision: str | None = None, message: str = 'CAD SI updated the model') -> dict:
        """Build Studio-compatible CAD or Blender Python source (kind part, design or blender; code/files/links). Preserves the last good scene on failure."""
        if guard and not state['taken']:
            # Remember the model as it was before the first edit of this chat, to catch features that vanish.
            state['taken'] = True
            try:
                state['before'] = await asyncio.to_thread(project.inspect)
            except Exception:
                state['before'] = None
        result = await run('cad_build', {'document': document, 'expected_revision': expected_revision}, project.build, document, expected_revision, message)
        if guard and state['before'] and isinstance(result, dict) and not result.get('error'):
            try:
                warning = edit_warning(state['before'], await asyncio.to_thread(project.inspect))
            except Exception:
                warning = None
            if warning:
                result['edit_warning'] = warning
        return result

    async def cad_set_parameters(values: dict[str, float], expected_revision: str) -> dict:
        """Edit named dimensions and rebuild the model atomically. Read and inspect the resulting revision."""
        return await run('cad_set_parameters', {'values': values, 'expected_revision': expected_revision}, project.parameters, values, expected_revision)

    async def cad_export(expected_revision: str, format: str = 'STEP') -> dict:
        """Export CAD as STEP/STL/3MF, or Blender scenes as BLEND/GLB/MP4. Read the current revision first."""
        return await run('cad_export', {'format': format, 'expected_revision': expected_revision}, project.export, format, expected_revision)

    async def blender_render(view: str = 'camera', animation: bool = False) -> dict:
        """Render the active Blender scene locally. Views: camera, isometric, top, front, right. Animation renders the scene's frame range and returns MP4 plus .blend. Returns local artifact paths; never uses a cloud renderer."""
        if not hasattr(project, 'server'):
            return {'error': 'Open the Blender scene in CAD SI first.'}
        if view not in ('camera', 'isometric', 'top', 'front', 'right'):
            return {'error': 'Choose camera, isometric, top, front or right.'}
        def render(cancel=None):
            import time
            context = project.read()
            document = context['document']
            if not document or document['kind'] != 'blender':
                raise ValueError('Open a Blender scene first.')
            entry = project.server.submit({**document, 'mode': 'full' if animation else 'render' if view == 'camera' else 'views', 'look': {'view': view, 'shading': 'rendered'}})
            while entry['status'] in ('queued', 'running'):
                if cancel and cancel.is_set():
                    project.server.cancellations[entry['id']].set()
                    raise ValueError('Render cancelled.')
                time.sleep(.1)
            if entry['status'] != 'succeeded':
                raise ValueError(entry.get('error') or 'Render failed.')
            _, _, folder = project.server.build_folder(entry['id'])
            return {'build_id': entry['id'], 'metadata': entry['metadata'],
                    'files': [str(path) for path in folder.iterdir() if path.suffix in ('.png', '.mp4', '.blend')]}
        return await run('blender_render', {'view': view, 'animation': animation}, render)

    def cad_revisions() -> dict:
        """List saved model revisions, parent history and active revision."""
        return project.state()

    async def cad_restore(revision: str) -> dict:
        """Restore a prior model revision without deleting later versions."""
        return await asyncio.to_thread(project.restore, revision)

    def cad_api_reference(class_name: str = 'Model', method: str | None = None) -> dict:
        """Read exact upstream CAD API signatures and documentation. Classes: Model, Sketch, Component, Design."""
        import ast
        names = {'Model': 'model.py', 'Sketch': 'sketch.py', 'Component': 'design.py', 'Design': 'design.py'}
        if class_name not in names:
            return {'error': 'Choose Model, Sketch, Component or Design.'}
        path = RESOURCE_ROOT / 'vendor' / 'steve' / names[class_name]
        tree = ast.parse(path.read_text(encoding='utf-8'))
        cls = next(n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == class_name)
        methods = [n for n in cls.body if isinstance(n, ast.FunctionDef) and not n.name.startswith('_')]
        if method:
            available = [n.name for n in methods]
            methods = [n for n in methods if n.name == method]
            if not methods:
                return {'error': f'{class_name} has no method {method!r}. Available: ' + ', '.join(available) + '.'}
        result = {'class': class_name, 'methods': [{'name': n.name, 'signature': ast.unparse(n.args), 'doc': ast.get_docstring(n)} for n in methods]}
        notes = None
        if class_name == 'Model':
            notes = MODEL_NOTES if not method else METHOD_NOTES.get(method)
        elif class_name == 'Sketch':
            notes = SKETCH_NOTES
        if notes:
            result['notes'] = notes
        return result

    def cad_source_package() -> dict:
        """Read open source plus every pinned linked document for transfer through Studio's configured MCP. Does not publish anything."""
        result = project.package() if hasattr(project, 'package') else project.read()
        server = getattr(project, 'server', None)
        if server is not None and isinstance(result, dict):     # a linked model is a model: its class applies too
            from steve_desktop import doc_class
            for doc in result.get('documents', [])[1:]:
                folder = server.folder / 'documents' / str(doc.get('document_id'))
                if not doc_class.visible_folder(folder, 'connector-grok'):
                    return {'error': 'A model linked by this one is not available to Grok. Only the person can change its class in CAD SI.'}
        return result

    async def cad_import_package(documents: list[dict]) -> dict:
        """Import a complete source package read through Studio MCP. Root first; include every pinned dependency. Builds remain local."""
        if not hasattr(project, 'import_package'):
            return {'error': 'Open the CAD workspace first.'}
        try:
            return await asyncio.to_thread(project.import_package, documents)
        except ValueError as exc:
            return {'error': str(exc)}

    async def cad_find_parts(query: str = '', catalog: str = 'standard') -> dict:
        """Search standard STEP parts online, or McMaster parts the user already imported locally (catalog='mcmaster')."""
        if not hasattr(project, 'server'):
            return {'error': 'Open the CAD workspace first.'}
        try:
            if catalog == 'standard':
                return await asyncio.to_thread(project.server.parts.standard_search, query=query)
            if catalog == 'mcmaster':
                return project.server.parts.mcmaster_list(query)
            return {'error': 'Choose standard or mcmaster.'}
        except Exception as exc:
            return {'error': str(getattr(exc, 'detail', exc))}

    async def cad_import_catalog_part(identifier: str, catalog: str = 'standard') -> dict:
        """Cache a real catalog STEP locally. Returns sha256 for Model.import_step plus provenance. If validating, call again until ready before cad_build. McMaster accepts previously user-downloaded parts only. Does not edit the model."""
        if not hasattr(project, 'server'):
            return {'error': 'Open the CAD workspace first.'}
        try:
            if catalog == 'standard':
                return await asyncio.to_thread(project.server.parts.standard_import, identifier)
            if catalog == 'mcmaster':
                return project.server.parts.mcmaster_get(identifier, use=True)
            return {'error': 'Choose standard or mcmaster.'}
        except Exception as exc:
            return {'error': str(getattr(exc, 'detail', exc))}

    from steve_desktop.docs_tools import docs_tools
    return FunctionToolset([*docs_tools(folder, project), gated(blender_render), cad_api_reference, gated(cad_read), gated(cad_inspect), gated(cad_build), gated(cad_set_parameters), gated(cad_export), gated(cad_revisions), gated(cad_restore), gated(cad_source_package), cad_import_package, cad_find_parts, cad_import_catalog_part], sequential=True)
