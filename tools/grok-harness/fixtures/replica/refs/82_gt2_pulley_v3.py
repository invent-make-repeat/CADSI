from steve import Model
import math
model = Model()
with model.sketch("pulley_profile", on="XZ") as s:
    s.polyline("pulley_outline", points=[(2.5, 0), (9, 0), (9, 0.5), (8.8, 0.7), (6.7, 0.7), (6.7, 8.3), (8.8, 8.3), (9, 8.5), (9, 9), (2.5, 9)], closed=True)
model.revolve("pulley_blank", "pulley_profile", axis="Z", body="pulley")
for i in range(20):
    model.cylinder(f"groove_{i}", radius=0.6, height=7.6, at=(6.7 * math.cos(math.radians(18 * i)), 6.7 * math.sin(math.radians(18 * i)), 0.7), direction=(0, 0, 1), op="cut", body="pulley")
result = model.result()