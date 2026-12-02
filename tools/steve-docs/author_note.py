"""Add a plain-words note to a docs node the way the bot does: save it as the node's `Notes` directive, then regenerate
that one section through the normal docs writer path (so it carries an inputs hash and goes stale like any prose).

    python author_note.py PROJECT NODE "Apply threadlocker (Loctite) before assembly"

The writer here is a stand-in for Grok: it returns the engineer's words unchanged. The real flow (Grok drafts, from
chat) is not wired yet; see README.
"""
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from steve_docs import build  # noqa: E402


class NoteWriter:
    name = 'note-1'

    def draft(self, request):
        return request.directive.strip()


def add_note(project, node_id, note, section='Notes'):
    path = Path(project) / 'docs' / 'nodes' / f'{node_id}.md'
    text = path.read_text(encoding='utf-8')
    line = f'  {section}: {note}\n'
    if re.search(rf'^  {section}:', text, re.M):
        text = re.sub(rf'^  {section}:.*\n', lambda _: line, text, count=1, flags=re.M)
    else:
        text = text.replace('\npin:', '\n' + line.rstrip('\n') + '\npin:', 1)  # directives end where the pin begins
    path.write_text(text, encoding='utf-8')
    return build.regen(project, NoteWriter(), ids=[node_id], only=[section])


if __name__ == '__main__':
    print(add_note(*sys.argv[1:4]))
