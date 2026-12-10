from steve import Model
import math

model = Model()

with model.sketch("u_sk", on="XZ") as s:
    s.polyline("u", [(-42, 0), (42, 0), (42, 130), (37, 130), (37, 5), (-37, 5), (-37, 130), (-42, 130)], closed=True)

model.extrude("channel", "u_sk", distance=71, both=True, op="new", body="footer")

model.cylinder("rod", radius=8, height=251, at=(0, 0, -250), direction=(0, 0, 1), op="join", body="footer")

model.cylinder("big_hole", radius=6.6, height=86, at=(-43, 0, 110), direction=(1, 0, 0), op="cut", body="footer")

model.cylinder("hole_a", radius=2.1, height=86, at=(-43, 0, 70), direction=(1, 0, 0), op="cut", body="footer")

for i, (y, z) in enumerate([(20, 110), (-20, 110), (18.808843, 70), (-18.808843, 70)]):
    model.cylinder(f"hole_b{i}", radius=2.1, height=86, at=(-43, y, z), direction=(1, 0, 0), op="cut", body="footer")

result = model.result()
