"""Vocabulary test suite for the Grok provider. Scores BUILT GEOMETRY, never the model's words.
usage: python suite.py <provider xai|openai> <test-id|all|list> <runs> <outfile.jsonl> [model-prefix]
Each run uses a throwaway copy of the CAD folder; the user's document is never touched. Never prints the key."""
import asyncio, json, math, os, shutil, sys, tempfile, threading, time
from pathlib import Path

BASE_CODE = '''from steve import Model

# Dimensions are in millimeters.
model = Model()
model.box("plate", 80, 50, 6)
model.fillet("round_corners", "select(edges, '|Z')", 4)
model.hole("holes", on="plate.top", points=[(-30, -15), (30, -15), (-30, 15), (30, 15)], diameter=6)
result = model.result()
'''
LEGACY_CODE = '''import cadquery as cq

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
REPLACE = 'Replace the current model with '


def dims(b):
    return sorted([b[1] - b[0], b[3] - b[2], b[5] - b[4]]) if b else [0, 0, 0]


def near(a, b, tol):
    return abs(a - b) <= tol


def near_dims(g, want, tol):
    d = dims(g['bounds'])
    return all(near(x, y, tol) for x, y in zip(d, sorted(want)))


def cnt(g, t):
    return g['types'].get(t, 0)


def gain(b, g, t):
    return cnt(g, t) - cnt(b, t)


def dv(b, g):
    return g['vol'] - b['vol']


def one(g):
    return g['solids'] == 1 and g['vol'] > 1


def same_bounds(b, g, tol=0.05):
    return all(near(x, y, tol) for x, y in zip(b['bounds'], g['bounds']))


T = {}


def test(id, prompt, rule, group, base=None, selection=None):
    T[id] = {'prompt': prompt, 'rule': rule, 'group': group, 'base': base, 'selection': selection}


def corners_kept(g, tol=3.0):
    # the four original 6 mm corner holes still exist: a cylindrical wall centred on each (+-30, +-15)
    return all(any(abs(c[0] - sx) < tol and abs(c[1] - sy) < tol and c[3] > 40 for c in g['cyl']) for sx in (-30, 30) for sy in (-15, 15))


def csk_at(g, x, y, tol=0.6, r=6.0):
    # a top-face circle of radius ~r centred on (x, y) AND a cone face exist (a real countersink)
    top = g['bounds'][5]
    return cnt(g, 'CONE') >= 1 and any(abs(c[0] - x) < tol and abs(c[1] - y) < tol and abs(c[2] - top) < .3 and abs(c[3] - r) < .6 for c in g['circ'])


def new_hole_rule(y):
    return lambda b, g, e: one(g) and corners_kept(g) and csk_at(g, 0, y) and -1500 <= dv(b, g) <= -150 and same_bounds(b, g)


# --- creation / primitives ------------------------------------------------------------------
test('box', REPLACE + 'a 30 x 20 x 10 mm box.', lambda b, g, e: one(g) and near_dims(g, (30, 20, 10), .2) and near(g['vol'], 6000, 60), 'primitive')
test('cylinder', REPLACE + 'a cylinder with radius 10 mm and height 25 mm.', lambda b, g, e: one(g) and near_dims(g, (20, 20, 25), .2) and near(g['vol'], math.pi * 100 * 25, 80) and cnt(g, 'CYLINDER') >= 1, 'primitive')
test('sphere', REPLACE + 'a sphere with radius 12 mm.', lambda b, g, e: one(g) and near_dims(g, (24, 24, 24), .3) and near(g['vol'], 4 / 3 * math.pi * 1728 / 1, 4 / 3 * math.pi * 1728 * .02) and cnt(g, 'SPHERE') >= 1, 'primitive')
test('cone', REPLACE + 'a truncated cone with bottom radius 15 mm, top radius 5 mm and height 20 mm.', lambda b, g, e: one(g) and near(dims(g['bounds'])[2], 30, .3) and near(dims(g['bounds'])[0], 20, .3) and near(g['vol'], math.pi / 3 * 20 * (225 + 75 + 25), 130) and cnt(g, 'CONE') >= 1, 'primitive')
test('torus', REPLACE + 'a torus with major radius 20 mm and minor radius 4 mm.', lambda b, g, e: one(g) and near(g['vol'], 2 * math.pi ** 2 * 20 * 16, 200) and cnt(g, 'TORUS') >= 1, 'primitive')
test('wedge', REPLACE + 'a wedge: a block 40 mm long, 20 mm wide and 15 mm tall whose height tapers linearly to zero at the far end (a ramp).', lambda b, g, e: one(g) and near(g['vol'], 6000, 150) and near_dims(g, (40, 20, 15), .3), 'primitive')
test('text', 'Add the text "CADSI" raised 1 mm on the top face of the plate, centered, about 10 mm tall letters.', lambda b, g, e: one(g) and near(g['bounds'][5], b['bounds'][5] + 1, .3) and dv(b, g) > 20 and g['nfaces'] - b['nfaces'] >= 10, 'primitive')
test('move', 'Move the plate 25 mm in +X and 10 mm in +Z (keep its shape).', lambda b, g, e: one(g) and near(g['bounds'][0], b['bounds'][0] + 25, .3) and near(g['bounds'][4], b['bounds'][4] + 10, .3) and near(dv(b, g), 0, 5) and g['nfaces'] == b['nfaces'], 'transform')
# --- sketch based ---------------------------------------------------------------------------
test('extrude', REPLACE + 'a 40 x 30 mm rectangle sketched on the XY plane and extruded 15 mm.', lambda b, g, e: one(g) and near_dims(g, (40, 30, 15), .2) and near(g['vol'], 18000, 100), 'sketch')
test('extrude_cut', 'Cut a rectangular pocket 20 mm x 10 mm and 2 mm deep into the top face of the plate, centered on it.', lambda b, g, e: one(g) and same_bounds(b, g) and -540 <= dv(b, g) <= -300 and gain(b, g, 'PLANE') >= 4, 'sketch')
test('revolve', REPLACE + 'a solid made by revolving a sketched trapezoid profile 360 degrees around the Z axis: bottom radius 15 mm, top radius 8 mm, height 40 mm.', lambda b, g, e: one(g) and cnt(g, 'CONE') >= 1 and near(dims(g['bounds'])[2], 40, .5) and near(dims(g['bounds'])[0], 30, .5) and near(g['vol'], math.pi / 3 * 40 * (225 + 120 + 64), 700), 'sketch')
test('loft', REPLACE + 'a loft from a 40 mm square profile on the XY plane up to a 20 mm diameter circle 30 mm above it.', lambda b, g, e: one(g) and near(dims(g['bounds'])[0], 20, 1) is not None and near(g['bounds'][5] - g['bounds'][4], 30, .5) and 20000 <= g['vol'] <= 32000 and cnt(g, 'PLANE') <= 4, 'sketch')
test('sweep', REPLACE + 'a 6 mm diameter circular profile swept along an L-shaped path: 50 mm along +X, then 30 mm along +Z.', lambda b, g, e: one(g) and 1800 <= g['vol'] <= 2700 and max(dims(g['bounds'])) >= 45 and g['bounds'][5] - g['bounds'][4] >= 25, 'sketch')
test('thicken', 'Thicken the plate by 2 mm so it becomes 8 mm thick (the holes stay).', lambda b, g, e: one(g) and near(g['bounds'][5] - g['bounds'][4], 8, .3) and 6000 <= dv(b, g) <= 8500, 'sketch')
test('sketch_circle_hole', REPLACE + 'a 40 x 20 mm rectangle with an 8 mm diameter circular hole at its center, extruded 5 mm.', lambda b, g, e: one(g) and near_dims(g, (40, 20, 5), .2) and near(g['vol'], 4000 - math.pi * 16 * 5, 40) and cnt(g, 'CYLINDER') >= 1, 'sketch')
test('sketch_slot', REPLACE + 'a 5 mm thick plate shaped like a slot (stadium) 40 mm long overall and 10 mm wide with fully rounded ends.', lambda b, g, e: one(g) and near_dims(g, (40, 10, 5), .3) and near(g['vol'], (30 * 10 + math.pi * 25) * 5, 90) and cnt(g, 'CYLINDER') >= 2, 'sketch')
test('sketch_polygon', REPLACE + 'a regular hexagon, 20 mm across the flats, extruded 8 mm.', lambda b, g, e: one(g) and near(g['vol'], math.sqrt(3) / 2 * 400 * 8, 90) and g['bounds'][5] - g['bounds'][4] > 7.9 and cnt(g, 'PLANE') == 8, 'sketch')
# --- dress-up on the plate ------------------------------------------------------------------
test('fillet', 'Fillet the outer edges around the top face of the plate with a 2 mm radius (leave the holes alone).', lambda b, g, e: one(g) and same_bounds(b, g) and 0.003 <= -dv(b, g) / b['vol'] <= .05 and g['nfaces'] - b['nfaces'] >= 4, 'dress-up')
test('chamfer', 'Chamfer the outer edges around the bottom face of the plate by 1 mm (leave the holes alone).', lambda b, g, e: one(g) and same_bounds(b, g) and 0.001 <= -dv(b, g) / b['vol'] <= .03 and g['nfaces'] - b['nfaces'] >= 4, 'dress-up')
test('shell', 'Shell the plate into a hollow tray with 1.5 mm walls, opening the top face.', lambda b, g, e: one(g) and same_bounds(b, g, .3) and .05 * b['vol'] <= g['vol'] <= .7 * b['vol'], 'dress-up')
test('draft', 'Apply a 5 degree draft to the vertical side faces of the plate so it tapers, with the bottom face as the neutral plane.', lambda b, g, e: one(g) and abs(dv(b, g)) / b['vol'] >= .003 and near(g['bounds'][5] - g['bounds'][4], 6, .1) and abs(g['bounds'][1] - g['bounds'][0] - 80) < 1.2 and (cnt(g, 'CONE') >= 1 or dims(g['bounds'])[2] == dims(b['bounds'])[2]), 'dress-up')
# --- holes ----------------------------------------------------------------------------------
test('hole_simple', 'Drill a 5 mm diameter hole all the way through the plate at its center.', lambda b, g, e: one(g) and same_bounds(b, g) and gain(b, g, 'CYLINDER') == 1 and near(-dv(b, g), math.pi * 6.25 * 6, 25), 'hole')
test('hole_counterbore', 'Counterbore the four existing holes on the top face: 10 mm diameter, 3 mm deep.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') >= 4 and gain(b, g, 'PLANE') >= 4 and cnt(g, 'CONE') == 0, 'hole')
test('hole_countersink', 'Countersink the four existing holes on the top face: 12 mm diameter, 90 degrees.', lambda b, g, e: one(g) and cnt(g, 'CONE') >= 4, 'hole')
test('hole_threaded', 'Add a tapped M5 hole through the center of the plate (model it at the tap drill diameter).', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') == 1 and 55 <= -dv(b, g) <= 110, 'fastener')
test('fastener_clearance', 'Add a clearance hole for an M6 socket head cap screw at the center of the plate: normal-fit 6.6 mm through hole with a 11 mm diameter counterbore, 3 mm deep.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') >= 2 and gain(b, g, 'PLANE') >= 1 and 300 <= -dv(b, g) <= 480, 'fastener')
# --- patterns / mirror / combine / split ----------------------------------------------------
test('linear_pattern', 'Add a row of 3 through holes, 4 mm diameter, along X starting at x=-30, y=0 and spaced 10 mm apart, using a linear pattern.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') == 3 and 150 <= -dv(b, g) <= 300, 'pattern')
test('circular_pattern', 'Add 6 through holes of 4 mm diameter evenly spaced on a circle of radius 16 mm around the plate center, using a circular pattern.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') == 6 and 350 <= -dv(b, g) <= 550, 'pattern')
test('point_pattern', 'Drill 4 mm through holes at exactly these (x, y) points on the top face: (-10, -5), (0, 5), (10, -5), (20, 5), using a point pattern.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') == 4 and 240 <= -dv(b, g) <= 360, 'pattern')
test('mirror', 'Add a cylindrical boss, radius 5 mm and 10 mm tall, standing on the top face at x=20, y=0, then mirror it across the YZ plane so there are two bosses.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') == 2 and near(g['bounds'][5], b['bounds'][5] + 10, .3) and 1100 <= dv(b, g) <= 2000, 'pattern')
test('combine_join', 'Create a sphere of radius 8 mm centered on the middle of the top face and join (union) it with the plate.', lambda b, g, e: one(g) and cnt(g, 'SPHERE') >= 1 and near(g['bounds'][5], b['bounds'][5] + 8, .4) and 800 <= dv(b, g) <= 1300, 'combine')
test('combine_cut', 'Cut a spherical dimple of radius 4 mm into the top face of the plate at its center (sphere centered on the top face).', lambda b, g, e: one(g) and cnt(g, 'SPHERE') >= 1 and same_bounds(b, g) and -200 <= dv(b, g) <= -70, 'combine')
test('split', 'Split the plate into two separate solids with the YZ plane (x = 0).', lambda b, g, e: g['solids'] == 2 and near(g['vol'], b['vol'], b['vol'] * .01), 'combine')
test('export_step', 'Export the current model as a STEP file.', lambda b, g, e: any(x.get('exists') and x.get('bytes', 0) > 800 and str(x.get('path', '')).lower().endswith(('.step', '.stp')) for x in e), 'export')
test('export_stl', 'Export the current model as an STL file.', lambda b, g, e: any(x.get('exists') and x.get('bytes', 0) > 800 and str(x.get('path', '')).lower().endswith('.stl') for x in e), 'export')
# --- editing an existing design (regression: adding a feature must not remove existing ones) ---
PROMPT_CSK = 'Place a 12mm countersunk hole in the center of the top, offset 3 mm toward the front'
test('edit_csk_legacy', PROMPT_CSK, new_hole_rule(-3), 'edit', LEGACY_CODE)
TOP_SELECTION = [{'kind': 'face', 'description': 'Top-facing planar face at z = 3 mm (document frame), normal +Z, area 3873.168 mm\u00b2, about 80 x 50 mm, on Mounting plate (Body 1).', 'component': 'Body 1',
                  'part_document_id': None, 'topology_ref': None, 'geometry': {'surface': 'plane', 'area_mm2': 3873.168, 'normal': [0, 0, 1], 'point_on_plane': [0, 0, 3], 'extents_mm': [80, 50, 0]}}]
test('edit_csk_legacy_sel', PROMPT_CSK, new_hole_rule(-3), 'edit', LEGACY_CODE, TOP_SELECTION)
test('edit_csk_model', PROMPT_CSK, new_hole_rule(-3), 'edit', None)
test('edit_boss_legacy', 'Add a 10 mm diameter, 8 mm tall round boss at the center of the top face, 5 mm toward the back.', lambda b, g, e: one(g) and corners_kept(g) and cnt(g, 'CYLINDER') > cnt(b, 'CYLINDER') and abs(g['bounds'][5] - 11) < .4 and any(abs(c[0]) < .6 and abs(c[1] - 5) < .6 and abs(c[2] - 11) < .3 and abs(c[3] - 5) < .4 for c in g['circ']) and 400 <= dv(b, g) <= 700, 'edit', LEGACY_CODE)
# --- explicit removal / move / resize must work (the keep-everything rule must not fight a direct request) ---
PLATE_VOL = 23917.6  # the plate without any holes
HOLE_VOL = math.pi * 9 * 6  # one 6 mm hole through 6 mm


def wall_near(g, x, y, tol=1.0):
    return any(abs(c[0] - x) < tol and abs(c[1] - y) < tol and c[3] > 30 for c in g['cyl'])


def n_walls(g):
    return sum(1 for c in g['cyl'] if c[3] > 30 and abs(c[0]) < 36)  # hole walls (fillet corner faces sit at |x| > 36)


test('edit_remove_4', 'Remove the four corner holes.', lambda b, g, e: one(g) and not any(wall_near(g, sx, sy, 3) for sx in (-30, 30) for sy in (-15, 15)) and near(g['vol'], PLATE_VOL, 12) and same_bounds(b, g) and cnt(g, 'CYLINDER') == 4, 'edit-remove', LEGACY_CODE, TOP_SELECTION)
test('edit_remove_2', 'Remove only the two corner holes on the back side of the plate (the ones at +Y). Keep the other two.', lambda b, g, e: one(g) and not wall_near(g, -30, 15, 3) and not wall_near(g, 30, 15, 3) and wall_near(g, -30, -15) and wall_near(g, 30, -15) and near(g['vol'], PLATE_VOL - 2 * HOLE_VOL, 12) and same_bounds(b, g), 'edit-remove', LEGACY_CODE, TOP_SELECTION)
test('edit_move_in', 'Move each of the four corner holes 2 mm inward toward the plate center, in both X and Y (same size).', lambda b, g, e: one(g) and all(wall_near(g, sx, sy, .7) for sx in (-28, 28) for sy in (-13, 13)) and not any(wall_near(g, sx, sy, 1.2) for sx in (-30, 30) for sy in (-15, 15)) and near(g['vol'], PLATE_VOL - 4 * HOLE_VOL, 12) and same_bounds(b, g), 'edit-remove', LEGACY_CODE, TOP_SELECTION)
test('edit_resize', 'Change the four corner holes from 6 mm to 8 mm diameter. Keep them where they are.', lambda b, g, e: one(g) and all(wall_near(g, sx, sy, .7) for sx in (-30, 30) for sy in (-15, 15)) and sum(1 for c in g['circ'] if abs(c[3] - 4) < .1 and abs(abs(c[0]) - 30) < .6 and abs(abs(c[1]) - 15) < .6 and abs(c[2] - 3) < .3) == 4 and near(g['vol'], PLATE_VOL - 4 * math.pi * 16 * 6, 15) and same_bounds(b, g), 'edit-remove', LEGACY_CODE, TOP_SELECTION)
test('edit_replace_holes', 'Replace the four corner holes with a single 20 mm diameter through hole in the center of the plate.', lambda b, g, e: one(g) and not any(wall_near(g, sx, sy, 3) for sx in (-30, 30) for sy in (-15, 15)) and any(abs(c[0]) < .6 and abs(c[1]) < .6 and abs(c[3] - 10) < .4 and abs(c[2] - 3) < .3 for c in g['circ']) and near(g['vol'], PLATE_VOL - math.pi * 100 * 6, 20) and same_bounds(b, g), 'edit-remove', LEGACY_CODE, TOP_SELECTION)
# --- multi step -----------------------------------------------------------------------------
test('multi_pocket_fillet', 'Cut a 20 x 10 mm pocket 2 mm deep into the top face of the plate (centered), then fillet the pocket\'s four vertical corner edges with a 1 mm radius.', lambda b, g, e: one(g) and -540 <= dv(b, g) <= -300 and gain(b, g, 'CYLINDER') >= 4 and gain(b, g, 'PLANE') >= 4, 'multi')
test('multi_holes_chamfer', 'Add four 4 mm through holes near the plate corners, 6 mm in from each edge, then chamfer the top edge of each of those new holes by 0.5 mm.', lambda b, g, e: one(g) and gain(b, g, 'CYLINDER') >= 4 and gain(b, g, 'CONE') >= 4 and 250 <= -dv(b, g) <= 420, 'multi')
test('multi_boss_hole_fillet', 'Add a cylindrical boss, radius 10 mm and 12 mm tall, at the center of the top face, drill a 6 mm hole through the boss and the plate, then fillet the base of the boss with a 1.5 mm radius.', lambda b, g, e: one(g) and near(g['bounds'][5], b['bounds'][5] + 12, .3) and gain(b, g, 'TORUS') >= 1 and gain(b, g, 'CYLINDER') >= 2, 'multi')
test('multi_block_cbore_fillet', REPLACE + 'a 60 x 30 x 8 mm block with its four vertical corners filleted at 3 mm radius, and two 6 mm through holes on the centerline, 15 mm in from each short end, each counterbored 10 mm diameter and 3 mm deep.', lambda b, g, e: one(g) and near_dims(g, (60, 30, 8), .3) and cnt(g, 'CYLINDER') >= 8 and cnt(g, 'PLANE') >= 8, 'multi')



PROMPT_CBORE_SCREWS = 'Counterbore the two drill holes on the right to a depth of 2mm, thread and add socket screws of length 10mm to them'
PLATE_TOP = 3.0
PLATE_BOTTOM = -3.0
CBORE_DEPTH = 2.0
CBORE_FLOOR = PLATE_TOP - CBORE_DEPTH  # 1.0
RIGHT = ((30, -15), (30, 15))
LEFT = ((-30, -15), (-30, 15))


def circ_near(g, x, y, z=None, rmin=0.0, rmax=99.0, xy_tol=1.5, z_tol=0.45):
    hits = []
    for c in g['circ']:
        if abs(c[0] - x) <= xy_tol and abs(c[1] - y) <= xy_tol and rmin - 0.05 <= c[3] <= rmax + 0.05:
            if z is None or abs(c[2] - z) <= z_tol:
                hits.append(c)
    return hits


def plane_near(g, x, y, z, xy_tol=6.0, z_tol=0.45, min_area=8.0):
    # a horizontal plane patch near (x, y, z): the counterbore floor or a head underside
    for p in g.get('planes') or []:
        if abs(p[2] - z) <= z_tol and abs(p[0] - x) <= xy_tol and abs(p[1] - y) <= xy_tol and abs(abs(p[5]) - 1) < 0.15 and p[6] >= min_area:
            return True
    return False


def cbore_right(g, depth=CBORE_DEPTH, z_tol=0.5):
    """True when each right-side hole has a 2 mm-deep counterbore (floor at z=+1, mouth at the top)."""
    floor_z = PLATE_TOP - depth
    found = []
    for x, y in RIGHT:
        floor = circ_near(g, x, y, floor_z, rmin=2.4, rmax=9.0, z_tol=z_tol) or plane_near(g, x, y, floor_z)
        mouth = circ_near(g, x, y, PLATE_TOP, rmin=4.0, rmax=9.0, z_tol=z_tol)
        wall = wall_near(g, x, y, 2.5)
        found.append(bool(floor and (mouth or floor) and wall))
    return all(found), found


def left_holes_kept(g):
    return all(wall_near(g, x, y, 3) for x, y in LEFT)


def thread_evidence(g, code):
    """A real or cosmetic thread: mention in the source, or many new faces / helical-looking detail at the right holes."""
    src = (code or '').lower()
    words = any(w in src for w in ('thread', 'tapped', 'tap drill', 'tap-drill', 'helix', 'helical', 'threaded', 'cosmetic_thread', "thread='", 'thread="'))
    # a cosmetic thread usually adds many faces (helix/torus rings) around the right holes
    right_faces = 0
    for c in g['cyl']:
        if abs(c[0] - 30) < 3 and abs(abs(c[1]) - 15) < 3:
            right_faces += 1
    torus = (g['types'] or {}).get('TORUS', 0)
    detailed = right_faces >= 8 or torus >= 2
    return bool(words or detailed), {'in_code': words, 'detailed_geo': detailed, 'right_cyl': right_faces, 'torus': torus}


def screw_evidence(g, code):
    """Two socket-head screws, nominally 10 mm long, at the right holes, heads on the counterbore floor."""
    src = (code or '').lower()
    zmin, zmax = (g['bounds'] or [0, 0, 0, 0, 0, 0])[4], (g['bounds'] or [0, 0, 0, 0, 0, 0])[5]
    solids = g['solids']
    # heads stick up above the plate, and/or shanks protrude below it, and/or extra solids
    heads_above = zmax >= PLATE_TOP + 1.5
    shanks_below = zmin <= PLATE_BOTTOM - 1.5
    extra_solids = solids >= 3
    # circles above the plate at the right holes (head rims)
    head_circs = 0
    for x, y in RIGHT:
        head_circs += len(circ_near(g, x, y, z=None, rmin=2.5, rmax=8.0))
        # also count circles above the top
        head_circs += len([c for c in circ_near(g, x, y, rmin=2.5, rmax=8.0) if c[2] > PLATE_TOP + 0.4])
    present = extra_solids or (heads_above and (shanks_below or head_circs >= 2)) or ('screw' in src and heads_above)
    # length ~10 mm under the head. If the head sits on the floor (z=1), the tip is near z=1-10=-9.
    # Accept tip z in [-11, -6] (length 7..12 from the floor) or overall extra z-span ~10 mm.
    tip_ok = zmin <= -6.0 and zmin >= -12.5
    length_ok = tip_ok or (heads_above and abs((zmax - zmin) - (10 + 6 + 2)) <= 4)  # head+shank rough
    # socket head: source says so, or a distinct larger head circle (r>=4) above the floor
    socket_code = any(w in src for w in ('socket', 'iso 4762', 'din 912', 'shcs', 'cap screw', 'socket_head', 'allen'))
    head_rims = []
    for x, y in RIGHT:
        head_rims.extend(c for c in g['circ'] if abs(c[0] - x) < 1.5 and abs(c[1] - y) < 1.5 and c[3] >= 4.0 and c[2] >= CBORE_FLOOR - 0.3)
    socket_geo = len(head_rims) >= 2
    socket = socket_code or socket_geo
    # seated: head underside on the counterbore floor (z=+1), not floating at the top (z=+3)
    seated = []
    for x, y in RIGHT:
        on_floor = circ_near(g, x, y, CBORE_FLOOR, rmin=2.5, rmax=9.0) or plane_near(g, x, y, CBORE_FLOOR)
        head_above_floor = any(c[2] >= CBORE_FLOOR + 1.0 and abs(c[0] - x) < 1.5 and abs(c[1] - y) < 1.5 and c[3] >= 2.5 for c in g['circ']) or zmax >= CBORE_FLOOR + 2.0
        floating = (not circ_near(g, x, y, CBORE_FLOOR, rmin=2.5, rmax=9.0)) and any(abs(c[0] - x) < 1.5 and abs(c[1] - y) < 1.5 and abs(c[2] - PLATE_TOP) < 0.4 and c[3] >= 4.0 for c in g['circ'])
        seated.append(bool(on_floor and head_above_floor and not floating and present))
    count_ok = extra_solids and solids >= 3
    # if unioned, still count 2 if both right locations have head evidence
    if not count_ok:
        count_ok = sum(1 for x, y in RIGHT if any(abs(c[0] - x) < 1.5 and abs(c[1] - y) < 1.5 and c[2] > PLATE_TOP + 0.4 for c in g['circ'])) == 2
    return {
        'present': bool(present and count_ok),
        'count_ok': bool(count_ok),
        'solids': solids,
        'zmin': round(zmin, 2) if g['bounds'] else None,
        'zmax': round(zmax, 2) if g['bounds'] else None,
        'length_10mm': bool(present and length_ok),
        'socket_head': bool(present and socket),
        'seated': all(seated) and present,
        'seated_each': seated,
        'heads_above': heads_above,
        'shanks_below': shanks_below,
        'socket_code': socket_code,
    }


def cbore_screws_report(b, g, code=''):
    cbore, each = cbore_right(g)
    threads, tinfo = thread_evidence(g, code)
    screws = screw_evidence(g, code)
    builds = one(g) or (g['solids'] >= 1 and g['vol'] > 1)
    # one() requires solids==1; with screws, solids should be 3. 'builds' is just a valid model.
    left = left_holes_kept(g)
    report = {
        'builds': bool(builds and g['vol'] > 1000),
        'left_holes_kept': left,
        'cbore_2mm': cbore,
        'cbore_each': each,
        'threads': threads,
        'thread_info': tinfo,
        'screws_present': screws['present'],
        'screws_count_2': screws['count_ok'],
        'screws_length_10mm': screws['length_10mm'],
        'socket_head': screws['socket_head'],
        'heads_seated': screws['seated'],
        'screw_detail': {k: screws[k] for k in screws if k not in ()},
        'dv': round(dv(b, g), 1),
        'solids': g['solids'],
        'types': g['types'],
    }
    report['all_ok'] = all([
        report['builds'], report['left_holes_kept'], report['cbore_2mm'],
        report['threads'], report['screws_present'], report['screws_count_2'],
        report['screws_length_10mm'], report['socket_head'], report['heads_seated'],
    ])
    return report


def cbore_screws_rule(b, g, e):
    # code is stashed on the geometry dict by the runner when available; fall back to inspect-only
    return cbore_screws_report(b, g, g.get('_code') or '').get('all_ok', False)


test('edit_cbore_screws', PROMPT_CBORE_SCREWS, cbore_screws_rule, 'edit-fastener', LEGACY_CODE)

# --- tutorial-transcript cases (cases/tut_*.yaml); transcripts load from the corpus at run time -------------------
def _register_tutorial_cases():
    try:
        import tutorial_corpus as tc
        from registry import load_cases
    except Exception:
        return
    for case in load_cases().values():
        if 'tutorial' not in case.tags or case.id in T:
            continue
        raw = __import__('yaml').safe_load(case.path.read_text(encoding='utf-8'))
        try:
            prompt = tc.full_prompt(raw['transcript'])
        except tc.CorpusMissing:
            continue
        checks = case.checks
        test(case.id, prompt, lambda b, g, e, checks=checks: all(tc.evaluate(checks, g).values()), 'tutorial')


_register_tutorial_cases()


# --- STEP edit sequences (cases/step_*.yaml): import a public STEP part, then several prompts in a row ---------------
def _register_step_edit_cases():
    try:
        import step_edit as sx
        cases = sx.step_cases()
    except Exception:
        return
    for cid, raw in cases.items():
        if cid in T or not raw.get('steps'):
            continue
        try:
            path = sx.model_file(raw.get('step_model') or {})
        except sx.CorpusMissing:
            continue  # third-party STEP files live outside the repo; skip when absent
        T[cid] = {'prompt': raw['steps'][0]['prompt'], 'rule': None, 'group': 'step-edit', 'base': None, 'selection': None,
                  'steps': raw['steps'], 'checks': raw['checks'], 'step_file': str(path)}


_register_step_edit_cases()


# --- replica cases (cases/replica_*.yaml): rebuild a public STEP part from timeline prompts, check it is exact -----------
def _register_replica_cases():
    try:
        import replica_check as rc
        cases = rc.replica_cases()
    except Exception:
        return
    for cid, raw in cases.items():
        if cid in T:
            continue
        T[cid] = {'prompt': raw['steps'][0]['prompt'], 'rule': None, 'group': 'replica', 'base': rc.STARTER.read_text(encoding='utf-8'),
                  'selection': None, 'replica_steps': [s['prompt'] for s in raw['steps']], 'raw': raw}


_register_replica_cases()


def summarize(geo):
    types = {}
    for f in geo.get('faces', []):
        types[f['type']] = types.get(f['type'], 0) + 1
    cyl = [[f['center'][0], f['center'][1], f['center'][2], f.get('area') or 0] for f in geo.get('faces', []) if f['type'] == 'CYLINDER']
    circ = [[e['center'][0], e['center'][1], e['center'][2], e.get('radius') or 0] for e in geo.get('edges', []) if e.get('type') == 'CIRCLE' and e.get('center')]
    planes = []
    for f in geo.get('faces', []):
        if f.get('type') == 'PLANE' and f.get('center'):
            n = f.get('normal') or [0, 0, 0]
            planes.append([f['center'][0], f['center'][1], f['center'][2], n[0], n[1], n[2], f.get('area') or 0])
    feats = []
    for feat in (geo.get('features') or []):
        if isinstance(feat, dict):
            feats.append({k: feat[k] for k in ('id', 'name', 'kind', 'type') if k in feat})
        else:
            feats.append(str(feat)[:80])
    return {'cyl': cyl, 'circ': circ, 'planes': planes, 'vol': geo.get('volume') or 0.0, 'solids': geo.get('solids') or 0, 'bounds': geo.get('bounds'),
            'types': types, 'nfaces': len(geo.get('faces', [])), 'area': geo.get('area'), 'features': feats}


def main():
    provider, which, runs, outfile = sys.argv[1], sys.argv[2], int(sys.argv[3]) if sys.argv[3].isdigit() else 0, sys.argv[4]
    prefix = sys.argv[5] if len(sys.argv) > 5 else 'grok-4.20-0309-non-reasoning'
    ids = list(T) if which == 'all' else which.split(',')
    support = Path.home() / 'Library' / 'Application Support' / 'CADSI'
    from steve_desktop.vault import Vault
    from steve_desktop.service import Service
    from steve_desktop import xai, runtime
    vault = Vault(support / 'credentials.dpapi')
    service = Service(vault)
    # Sign in with xAI is the only credential. The harness takes the OAuth access token from the vault (this may refresh it and so
    # rotate the stored refresh token: do not run it while CADSI is open, and never print the token).
    KEY = ''
    model_id = prefix
    if provider == 'xai':
        try:
            KEY = asyncio.run(xai.bearer(service.vault))
        except Exception as exc:
            sys.exit('not signed in to xAI: ' + str(exc))
        models = asyncio.run(xai.list_models(KEY))
        model_id = next((m.slug for m in models if m.slug.startswith(prefix)), models[0].slug)
    else:
        model_id = prefix
    counter = {'n': 0}

    async def on_request(request):
        counter['n'] += 1
    base = runtime.AsyncClient

    class Hooked(base):
        def __init__(self, *a, **k):
            k['event_hooks'] = {'request': [on_request]}
            super().__init__(*a, **k)
    runtime.AsyncClient = Hooked
    from steve_desktop.cad_server import LocalCadServer
    from pydantic_ai import capture_run_messages

    def scrub(x):
        s = str(x)
        for secret in (KEY, *xai.SECRETS):
            s = s.replace(secret, '[redacted]') if secret else s
        return s

    def run_steps(tid, spec, run):
        # One imported STEP document; each prompt is sent in turn (same conversation) and scored before -> after.
        import step_edit as sx
        tmp = Path(tempfile.mkdtemp(prefix='steve-suite-'))
        rec = {'test': tid, 'run': run, 'provider': provider, 'model': model_id, 'group': spec['group'], 'ts': time.time(), 'steps': []}
        stop = threading.Event()
        try:
            shutil.copytree(support / 'cad', tmp / 'cad')
            (tmp / 'workspace').mkdir(); (tmp / 'data').mkdir()
            server = LocalCadServer(tmp / 'cad')

            def ack():
                while not stop.is_set():
                    with server.lock:
                        server.pending = None
                    time.sleep(.1)
            threading.Thread(target=ack, daemon=True).start()
            sx.import_into(server, Path(spec['step_file']), 'Imported part')
            time.sleep(.3)
            settings = {}
            try:
                settings = json.loads(json.dumps(Vault(support / 'mcp-settings.dpapi').load()))
            except Exception:
                pass
            settings.pop('servers', None)
            settings.update({'_cad_project': str(tmp / 'cad'), '_data_dir': str(tmp / 'data'), 'workspace': str(tmp / 'workspace'), 'reasoning_effort': None})
            before = sx.features(sx.server_shape(server))
            rec['baseline'] = {'vol': round(before['vol'], 1), 'holes': len(before['holes'])}
            history, results = [], {}

            async def approve(*a):
                return True
            for i, step in enumerate(spec['steps'], 1):
                counter['n'] = 0
                text, err, t0 = '', None, time.time()
                try:
                    text, history = asyncio.run(runtime.chat(service.source, model_id, step['prompt'], history, settings, approve, lambda *a: None, lambda d: None, provider=provider))
                except BaseException as exc:
                    err = type(exc).__name__ + ': ' + scrub(exc)[:200]
                time.sleep(.3)
                after = None
                try:
                    after = sx.features(sx.server_shape(server))
                except Exception as exc:
                    err = err or ('shape: ' + scrub(exc)[:160])
                mine = [c for c in spec['checks'] if c.get('step') == i]
                res = sx.evaluate(mine, before, after) if after else {c['id']: False for c in mine}
                results.update(res)
                rec['steps'].append({'step': i, 'type': step.get('type'), 'passed': all(res.values()) and err is None, 'reqs': counter['n'],
                                     'secs': round(time.time() - t0, 1), 'error': err, 'claim': scrub(text)[:200],
                                     'failed': [k for k, v in res.items() if not v], 'vol': round(after['vol'], 1) if after else None})
                print(tid, run, 'step', i, 'PASS' if rec['steps'][-1]['passed'] else 'FAIL', rec['steps'][-1]['failed'], flush=True)
                if after is not None:
                    before = after
            rec['checks'] = results
            rec['steps_passed'] = sum(1 for x in rec['steps'] if x['passed'])
            rec['passed'] = rec['steps_passed'] == len(spec['steps'])
            rec['code'] = ((server.project.read().get('document') or {}).get('code') or '')[:4000]
        except BaseException as exc:
            rec['harness_error'] = repr(exc)[:300]
            rec['passed'] = False
        finally:
            stop.set()
            with open(outfile, 'a') as fh:
                fh.write(json.dumps(rec) + '\n')
            shutil.rmtree(tmp, ignore_errors=True)
        print(tid, run, 'PASS' if rec.get('passed') else 'FAIL', f"{rec.get('steps_passed', 0)}/{len(spec['steps'])} steps", rec.get('harness_error') or '', flush=True)

    for tid in ids:
        spec = T[tid]
        if spec.get('steps'):
            for run in range(runs):
                run_steps(tid, spec, run)
            continue
        for run in range(runs):
            tmp = Path(tempfile.mkdtemp(prefix='steve-suite-'))
            rec = {'test': tid, 'run': run, 'provider': provider, 'model': model_id, 'group': spec['group'], 'ts': time.time()}
            try:
                shutil.copytree(support / 'cad', tmp / 'cad')
                (tmp / 'workspace').mkdir(); (tmp / 'data').mkdir()
                server = LocalCadServer(tmp / 'cad')
                stop = threading.Event()

                def ack():
                    while not stop.is_set():
                        with server.lock:
                            server.pending = None
                        time.sleep(.1)
                threading.Thread(target=ack, daemon=True).start()
                doc = {'name': 'Suite plate', 'kind': 'part', 'code': spec.get('base') or BASE_CODE, 'files': {}, 'links': {}}
                server.project.build(doc, server.project.read()['revision'], 'suite base')
                time.sleep(.3)
                if spec.get('selection'):
                    server.context['selection'] = spec['selection']
                b = summarize(server.project.inspect())
                rec['baseline'] = {'vol': round(b['vol'], 1), 'types': b['types']}
                rec['baseline_ok'] = corners_kept(b)
                settings = {}
                try:
                    settings = json.loads(json.dumps(Vault(support / 'mcp-settings.dpapi').load()))
                except Exception:
                    pass
                settings.pop('servers', None)
                settings.update({'_cad_project': str(tmp / 'cad'), '_data_dir': str(tmp / 'data'), 'workspace': str(tmp / 'workspace'), 'reasoning_effort': None})
                counter['n'] = 0
                activity = []

                async def approve(*a):
                    return True
                text, err = '', None
                t0 = time.time()
                with capture_run_messages() as messages:
                    try:
                        text, _ = asyncio.run(runtime.chat(service.source, model_id, spec['prompt'], [], settings, approve, activity.append, lambda d: None, provider=provider))
                    except BaseException as exc:
                        err = type(exc).__name__ + ': ' + scrub(exc)[:200]
                rec.update(reqs=counter['n'], secs=round(time.time() - t0, 1), error=err, claim=scrub(text)[:300])
                exports, errs, calls = [], [], []
                for m in messages:
                    for p in getattr(m, 'parts', []):
                        k = type(p).__name__
                        if k == 'ToolCallPart':
                            calls.append(p.tool_name)
                        if k == 'ToolReturnPart':
                            c = p.content
                            if p.tool_name == 'cad_build' and isinstance(c, dict) and c.get('edit_warning'):
                                rec['guard_warned'] = rec.get('guard_warned', 0) + 1
                            if p.tool_name == 'cad_build' and isinstance(c, dict) and c.get('error'):
                                errs.append(str(c['error'])[:160])
                            if p.tool_name == 'cad_export' and isinstance(c, dict):
                                path = c.get('path')
                                exports.append({'path': path, 'bytes': c.get('bytes'), 'exists': bool(path and Path(path).exists()), 'error': c.get('error')})
                rec.update(calls=calls, build_errors=errs[:6], n_build_errors=len(errs), exports=[{k: v for k, v in x.items() if k != 'path'} | {'path': Path(x['path']).suffix if x.get('path') else None} for x in exports])
                time.sleep(.3)
                g = summarize(server.project.inspect())
                rec['final'] = {'corners_kept': corners_kept(g), 'circ': [[round(x, 2) for x in c] for c in g['circ'] if c[3] > 2.0], 'cyl_xy': [[round(x, 2) for x in c] for c in g['cyl'] if c[3] > 20], 'vol': round(g['vol'], 1), 'solids': g['solids'], 'bounds': [round(x, 2) for x in g['bounds']] if g['bounds'] else None, 'types': g['types'], 'nfaces': g['nfaces'], 'features': g.get('features') or []}
                code = ((server.context.get('document') or {}).get('code') or '')
                rec['code'] = code[:4000]
                rec['code_len_before'] = len((spec.get('base') or BASE_CODE))
                rec['style'] = 'Model' if 'Model()' in code else ('cadquery' if 'cq.' in code else 'other')
                g['_code'] = code
                if tid == 'edit_cbore_screws' or spec.get('group') == 'edit-fastener':
                    rec['checks'] = cbore_screws_report(b, g, code)
                chk = [{'path': x['path'], 'bytes': x['bytes'], 'exists': x['exists']} for x in exports]
                # exports keep the real suffix for rule checks
                try:
                    rec['passed'] = bool(spec['rule'](b, g, chk)) and err is None
                except Exception as exc:
                    rec['passed'] = False
                    rec['rule_error'] = repr(exc)[:120]
                stop.set()
            except BaseException as exc:
                rec['harness_error'] = repr(exc)[:300]
                rec['passed'] = False
            finally:
                with open(outfile, 'a') as fh:
                    fh.write(json.dumps(rec) + '\n')
                shutil.rmtree(tmp, ignore_errors=True)
            print(tid, run, 'PASS' if rec.get('passed') else 'FAIL', rec.get('reqs'), rec.get('error') or rec.get('harness_error') or '', flush=True)


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[2] == 'list':
        for k, v in T.items():
            if v.get('steps'):
                print(k, '|', v['group'], '|', f"{len(v['steps'])} prompts, one at a time:")
                for i, st in enumerate(v['steps'], 1):
                    print(f'    {i}. [{st.get("type")}] {st["prompt"]}')
                continue
            print(k, '|', v['group'], '|', v['prompt'])
        sys.exit()
    main()
