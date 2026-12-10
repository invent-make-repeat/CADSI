from steve import Model
import math

model = Model()

model.box("flange", length=30, width=30, height=6, at=(0, 0, -24.5))

model.cylinder("tube", radius=9.5, height=55, at=(0, 0, -27.5), direction=(0, 0, 1), op="join", body="flange")

with model.sketch("chamfer1", on="XY") as s:
    s.polyline("p1", [(12, 15), (15, 15), (15, 12)], closed=True)

model.extrude("cut1", "chamfer1", distance=6, op="cut", through_all=True)

with model.sketch("chamfer2", on="XY") as s:
    s.polyline("p2", [(-12, 15), (-15, 15), (-15, 12)], closed=True)

model.extrude("cut2", "chamfer2", distance=6, op="cut", through_all=True)

with model.sketch("chamfer3", on="XY") as s:
    s.polyline("p3", [(-12, -15), (-15, -15), (-15, -12)], closed=True)

model.extrude("cut3", "chamfer3", distance=6, op="cut", through_all=True)

with model.sketch("chamfer4", on="XY") as s:
    s.polyline("p4", [(12, -15), (15, -15), (15, -12)], closed=True)

model.extrude("cut4", "chamfer4", distance=6, op="cut", through_all=True)

model.body_name("flange", "bearing")

model.cylinder("bottom_recess", radius=8.2, height=1.4, at=(0, 0, -27.5), direction=(0, 0, 1), op="cut", body="flange")

model.cylinder("bottom_ring", radius=5.6, height=0.7, at=(0, 0, -26.8), direction=(0, 0, 1), op="join", body="flange")

model.cylinder("top_recess", radius=8.2, height=1.4, at=(0, 0, 27.5), direction=(0, 0, -1), op="cut", body="flange")

model.cylinder("top_ring", radius=5.6, height=0.7, at=(0, 0, 26.8), direction=(0, 0, -1), op="join", body="flange")

model.cylinder("bore", radius=5, height=60, at=(0, 0, -30), direction=(0, 0, 1), op="cut", body="flange")

points = [(10.253, 10.253), (-10.253, 10.253), (-10.253, -10.253), (10.253, -10.253)]
for i, (x, y) in enumerate(points):
    model.cylinder(f"mount_s{i}", radius=2.25, height=6, at=(x, y, -27.5), direction=(0, 0, 1), op="cut", body="flange")
    model.cylinder(f"mount_cb{i}", radius=4, height=4.4, at=(x, y, -27.5), direction=(0, 0, 1), op="cut", body="flange")

result = model.result()
