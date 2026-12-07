from steve import Model
import math

model = Model()

with model.sketch("bracket_profile", on="XZ") as s:
    s.line("leg1", (-47, 0), (0, 0))
    s.arc("bend", (0, 3), 3, 270, 360)
    s.polyline("rest", [(3, 3), (3, 50), (0, 50), (0, 3), (-47, 3), (-47, 0)], closed=False)

model.extrude("bracket", "bracket_profile", 50, direction=(0, 1, 0))

with model.sketch("gusset_profile", on="XZ") as s:
    a = math.degrees(math.atan2(0.6, -0.8))
    s.line('g_l1', (0, 3), (-13, 3))
    s.arc('g_a1', (-13, 4), 1, a, 270)
    s.line('g_l2', (-13.8, 4.6), (-1.8, 20.6))
    s.arc('g_a2', (-1, 20), 1, 0, a)
    s.line('g_l3', (0, 20), (0, 3))

model.extrude("gusset1", "gusset_profile", 3, direction=(0, 1, 0), op="join")

model.plane('mid_y', on='XZ', offset=-25)

model.mirror('gusset2', 'mid_y', features=['gusset1'])

model.fillet('inside_bend_fillet', 'edge(bracket.side(rest.side3)|bracket.side(rest.side2))', 0.5)

model.chamfer('base_free_corners', ['edge(bracket.side(rest.side4)|bracket.start)', 'edge(bracket.end|bracket.side(rest.side4))'], 4, angle=45)

model.chamfer('upright_top_corners', ['edge(bracket.side(rest.side1)|bracket.start)', 'edge(bracket.end|bracket.side(rest.side1))'], 4, angle=45)

model.fillet('chamfer_rounds', [ 'edge(base_free_corners.face(edge(bracket.side(rest.side4)|bracket.start))|bracket.side(rest.side4))', 'edge(base_free_corners.face(edge(bracket.side(rest.side4)|bracket.start))|bracket.start)', 'edge(base_free_corners.face(edge(bracket.end|bracket.side(rest.side4)))|bracket.side(rest.side4))', 'edge(base_free_corners.face(edge(bracket.end|bracket.side(rest.side4)))|bracket.end)', 'edge(upright_top_corners.face(edge(bracket.side(rest.side1)|bracket.start))|bracket.side(rest.side1))', 'edge(upright_top_corners.face(edge(bracket.side(rest.side1)|bracket.start))|bracket.start)', 'edge(upright_top_corners.face(edge(bracket.end|bracket.side(rest.side1)))|bracket.side(rest.side1))', 'edge(upright_top_corners.face(edge(bracket.end|bracket.side(rest.side1)))|bracket.end)' ], 1)

with model.sketch("slots", on="bracket.side(rest.side3)") as s:
    s.slot("slot1", start=(-37, 10), end=(-7, 10), radius=2)
    s.slot("slot2", start=(-37, 40), end=(-7, 40), radius=2)

model.extrude("slots_cut", "slots", through_all=True, op="cut")

model.cylinder("upright_hole", radius=11.25, height=5, at=(-1, 25, 28.75), direction=(1, 0, 0), op="cut")

model.cylinder("motor_hole1", radius=2, height=5, at=(-1, 9.5, 13.35), direction=(1, 0, 0), op="cut")
model.cylinder("motor_hole2", radius=2, height=5, at=(-1, 40.5, 13.35), direction=(1, 0, 0), op="cut")
model.cylinder("motor_hole3", radius=2, height=5, at=(-1, 9.5, 44.35), direction=(1, 0, 0), op="cut")
model.cylinder("motor_hole4", radius=2, height=5, at=(-1, 40.5, 44.35), direction=(1, 0, 0), op="cut")

result = model.result()
