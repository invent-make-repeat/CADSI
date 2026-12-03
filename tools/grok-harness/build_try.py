"""Build snippets directly (no model, no key) on a throwaway project; print errors and a geometry summary.
usage: python build_try.py snippets.json   (list of {name, code})"""
import json, shutil, sys, tempfile, threading, time
from pathlib import Path
support = Path.home() / 'Library' / 'Application Support' / 'CADSI'
from steve_desktop.cad_server import LocalCadServer
tmp = Path(tempfile.mkdtemp(prefix='steve-try-'))
shutil.copytree(support / 'cad', tmp / 'cad')
server = LocalCadServer(tmp / 'cad')
stop = threading.Event()
def ack():
    while not stop.is_set():
        with server.lock:
            server.pending = None
        time.sleep(.1)
threading.Thread(target=ack, daemon=True).start()
BASE = '''from steve import Model
model = Model()
model.box("plate", 80, 50, 6)
model.fillet("round_corners", "select(edges, '|Z')", 4)
model.hole("holes", on="plate.top", points=[(-30, -15), (30, -15), (-30, 15), (30, 15)], diameter=6)
'''
for item in json.load(open(sys.argv[1])):
    code = (BASE if item.get('base', True) else '') + item['code']
    if not item.get('base', True):
        pass
    doc = {'name': 'try', 'kind': 'part', 'code': code, 'files': {}, 'links': {}}
    rev = server.project.read()['revision']
    try:
        server.project.build(doc, rev, 'try')
        time.sleep(.3)
        geo = server.project.inspect()
        types = {}
        for f in geo['faces']:
            types[f['type']] = types.get(f['type'], 0) + 1
        print('OK  ', item['name'], 'vol', round(geo['volume'], 1), 'solids', geo['solids'], 'bounds', [round(x, 1) for x in geo['bounds']], types, flush=True)
    except BaseException as exc:
        print('FAIL', item['name'], str(exc)[:240], flush=True)
stop.set()
shutil.rmtree(tmp, ignore_errors=True)
