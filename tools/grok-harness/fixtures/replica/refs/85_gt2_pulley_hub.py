from steve import Model
import math
model = Model()
with model.sketch("pulley_profile", on="XZ") as s:
    s.polyline("pulley_outline", points=[(2.5, 0), (9, 0), (9, 5.5), (8.5, 6), (6.1, 6), (6.1, 13.6), (8.5, 13.6), (9, 14.1), (9, 14.6), (2.5, 14.6)], closed=True)
model.revolve("pulley_blank", "pulley_profile", axis="Z", body="pulley")
for i in range(20):
    model.cylinder(f"groove_{i}", radius=0.6, height=7.6, at=(6.1 * math.cos(math.radians(18 * i)), 6.1 * math.sin(math.radians(18 * i)), 6), direction=(0, 0, 1), op="cut", body="pulley")
model.cylinder("set_screw", radius=1.5, height=10, at=(0, 0, 2.6), direction=(1, 0, 0), op="cut", body="pulley")
result = model.result()