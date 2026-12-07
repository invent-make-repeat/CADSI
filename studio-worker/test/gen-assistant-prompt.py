"""Regenerates src/assistant-prompt.ts from the desktop assistant's prompts. Run from the fork's repo root:
python3 <worker>/test/gen-assistant-prompt.py   (needs the fork's src/ importable)"""
import json, sys
from pathlib import Path
sys.path[:0] = ['src', 'vendor']
from steve_desktop import runtime, agent_features
out = "// GENERATED from the desktop assistant's prompts (src/steve_desktop/runtime.py, agent_features.py) by test/gen-assistant-prompt.py. Do not edit by hand.\n"
out += "export const DEFAULT_PROMPT = " + json.dumps(agent_features.DEFAULT_PROMPT) + ";\n"
out += "export const XAI_CAD_NOTE = " + json.dumps(runtime.XAI_CAD_NOTE) + ";\n"
(Path(__file__).resolve().parent.parent / 'src' / 'assistant-prompt.ts').write_text(out)
