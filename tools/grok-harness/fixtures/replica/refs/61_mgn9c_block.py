from steve import Model
import math
model = Model()
with model.sketch("blk_sk", on="XZ") as s:
    s.polyline("blk_profile", [(-9.5, 2), (-5, 2), (-4.5, 2.5), (-4.5, 6.5), (4.5, 6.5), (4.5, 2.5), (5, 2), (9.5, 2), (10, 2.5), (10, 9.5), (9.5, 10), (-9.5, 10), (-10, 9.5), (-10, 2.5)])
model.extrude("blk_body", "blk_sk", distance=28.9, op="new", body="blk")
for i, x in enumerate([-4.5, 4.5]):
    model.cylinder(f"ridge_{i}", radius=0.75, height=28.9, at=(x, 0, 4.25), direction=(0, -1, 0), op="join", body="blk")
for i, (x, y) in enumerate([(-7.5, -9.45), (7.5, -9.45), (-7.5, -19.45), (7.5, -19.45)]):
    model.cylinder(f"bh_{i}", radius=1.5, height=4, at=(x, y, 6.5), direction=(0, 0, 1), op="cut", body="blk")
result = model.result()