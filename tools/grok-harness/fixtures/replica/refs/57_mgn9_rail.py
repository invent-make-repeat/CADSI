from steve import Model
import math
model = Model()
with model.sketch("rail_sk", on="XZ") as s:
    s.polyline("rail_profile", [(4.5, 6.5), (4.5, 5.05), (4.1, 271/60), (3.7, 271/60), (3.7, 239/60), (4.1, 239/60), (4.5, 3.45), (4.5, 0.5), (4, 0), (-4, 0), (-4.5, 0.5), (-4.5, 3.45), (-4.1, 239/60), (-3.7, 239/60), (-3.7, 271/60), (-4.1, 271/60), (-4.2, 4.65), (-4.5, 5.55), (-4.5, 6), (-4, 6.5)])
model.extrude("rail_body", "rail_sk", distance=95, op="new", body="rail")
model.plane("end_plane", on="YZ", offset=-5)
with model.sketch("bevel_a", on="end_plane") as s:
    s.polyline("bevel_a_tri", [(-1, -0.5), (0.5, 1), (0.5, -0.5)])
model.extrude("bevel_a_cut", "bevel_a", distance=10, op="cut", body="rail")
with model.sketch("bevel_b", on="end_plane") as s:
    s.polyline("bevel_b_tri", [(-94, -0.5), (-95.5, 1), (-95.5, -0.5)])
model.extrude("bevel_b_cut", "bevel_b", distance=10, op="cut", body="rail")
with model.sketch("corner_a", on="end_plane") as s:
    s.polyline("corner_a_tri", [(0.1, 4.651471863), (0.1, 9), (-2.974873734, 9)])
model.extrude("corner_a_cut", "corner_a", distance=15, direction=(1, 0, 1), op="cut", body="rail")
with model.sketch("corner_b", on="end_plane") as s:
    s.polyline("corner_b_tri", [(-95.1, 4.651471863), (-95.1, 9), (-92.025126266, 9)])
model.extrude("corner_b_cut", "corner_b", distance=15, direction=(1, 0, 1), op="cut", body="rail")
for i, y in enumerate([-7.5, -27.5, -47.5, -67.5, -87.5]):
    model.cylinder(f"cb_{i}", radius=3, height=4, at=(0, y, 3), direction=(0, 0, 1), op="cut", body="rail")
for i, y in enumerate([-7.5, -27.5, -47.5, -67.5, -87.5]):
    model.cylinder(f"sh_{i}", radius=1.75, height=4.5, at=(0, y, -1), direction=(0, 0, 1), op="cut", body="rail")
result = model.result()