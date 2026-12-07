from steve import Model
model = Model()
model.box("rail", 12, 8, 100, at=(0, 4, 50), centered=True)
model.chamfer("chamfer_long", "select(edges, '|Z')", 0.5, angle=45)
with model.sketch("left_groove", on="XY") as s:
    s.polyline("left_profile", [(-6.5, 4.325), (-6, 4.7), (-5.6, 5.5 - 4/15), (-5.2, 5.5 - 4/15), (-5.2, 5.5 + 4/15), (-5.6, 5.5 + 4/15), (-6, 6.3), (-6.5, 6.675)], closed=True)
with model.sketch("right_groove", on="XY") as s:
    s.polyline("right_profile", [(6.5, 4.325), (6, 4.7), (5.6, 5.5 - 4/15), (5.2, 5.5 - 4/15), (5.2, 5.5 + 4/15), (5.6, 5.5 + 4/15), (6, 6.3), (6.5, 6.675)], closed=True)
model.extrude("left_cut", "left_groove", through_all=True, op="cut")
model.extrude("right_cut", "right_groove", through_all=True, op="cut")
with model.sketch("bevel1", on="YZ") as s:
    s.polyline("tri1", [(6.5, -1), (9, 1.5), (9, -1)], closed=True)
model.extrude("bevel_cut1", "bevel1", distance=14, both=True, op="cut")
with model.sketch("bevel2", on="YZ") as s:
    s.polyline("tri2", [(1.5, -1), (-1, 1.5), (-1, -1)], closed=True)
model.extrude("bevel_cut2", "bevel2", distance=14, both=True, op="cut")
with model.sketch("bevel3", on="YZ") as s:
    s.polyline("tri3", [(6.5, 101), (9, 98.5), (9, 101)], closed=True)
model.extrude("bevel_cut3", "bevel3", distance=14, both=True, op="cut")
with model.sketch("bevel4", on="YZ") as s:
    s.polyline("tri4", [(1.5, 101), (-1, 98.5), (-1, 101)], closed=True)
model.extrude("bevel_cut4", "bevel4", distance=14, both=True, op="cut")
model.cylinder("cb1", radius=3, height=4.5, at=(0, 8, 10), direction=(0, -1, 0), op="cut")
model.cylinder("sh1", radius=1.75, height=3.5, at=(0, 3.5, 10), direction=(0, -1, 0), op="cut")
model.cylinder("cb2", radius=3, height=4.5, at=(0, 8, 35), direction=(0, -1, 0), op="cut")
model.cylinder("sh2", radius=1.75, height=3.5, at=(0, 3.5, 35), direction=(0, -1, 0), op="cut")
model.cylinder("cb3", radius=3, height=4.5, at=(0, 8, 60), direction=(0, -1, 0), op="cut")
model.cylinder("sh3", radius=1.75, height=3.5, at=(0, 3.5, 60), direction=(0, -1, 0), op="cut")
model.cylinder("cb4", radius=3, height=4.5, at=(0, 8, 85), direction=(0, -1, 0), op="cut")
model.cylinder("sh4", radius=1.75, height=3.5, at=(0, 3.5, 85), direction=(0, -1, 0), op="cut")
result = model.result()