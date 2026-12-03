import json, shutil, tempfile, threading, time, sys
from pathlib import Path
support = Path.home() / 'Library' / 'Application Support' / 'CADSI'
from steve_desktop.cad_server import LocalCadServer
LEGACY = '''import cadquery as cq

# Dimensions are in millimeters.
length = 80
width = 50
thickness = 6
hole_diameter = 6
edge_offset = 10

result = (
    cq.Workplane("XY")
    .box(length, width, thickness)
    .edges("|Z").fillet(4)
    .faces(">Z").workplane()
    .rect(length - 2 * edge_offset, width - 2 * edge_offset, forConstruction=True)
    .vertices()
    .hole(hole_diameter)
)
'''
tmp = Path(tempfile.mkdtemp(prefix='steve-dbg-'))
shutil.copytree(support / 'cad', tmp / 'cad')
server = LocalCadServer(tmp / 'cad')
stop = threading.Event()
def ack():
    while not stop.is_set():
        with server.lock:
            server.pending = None
        time.sleep(.1)
threading.Thread(target=ack, daemon=True).start()
doc = {'name': 'dbg', 'kind': 'part', 'code': LEGACY, 'files': {}, 'links': {}}
server.project.build(doc, server.project.read()['revision'], 'dbg')
time.sleep(.3)
g = server.project.inspect()
print(list(g))
for f in g['faces']:
    if f['type'] != 'PLANE': print({k: (round(v, 2) if isinstance(v, float) else v) for k, v in f.items() if k in ('type', 'area', 'center', 'reference')} , [round(x,2) for x in f['center']])
print(json.dumps(g['edges'][:3])[:600])
print({e.get('type') for e in g['edges']})
for e in g['edges']:
    if e.get('type')=='CIRCLE': print({k:v for k,v in e.items() if k!='id'}); break
shutil.rmtree(tmp, ignore_errors=True)
