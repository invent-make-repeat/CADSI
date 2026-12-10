from steve import Model
import math
model = Model()
with model.sketch("hex_sk", on="XY") as s:
    s.polygon("hex_p", center=(0, 0), radius=12 / math.sqrt(3), sides=6, inscribed=True, rotation=0)
model.extrude("hex_prism", "hex_sk", distance=8, op="new", body="coupler")
with model.sketch("chamfer_sk", on="XZ") as s:
    s.polyline("chamfer_p", points=[(0, 0), (12 / math.sqrt(3) - 0.5, 0), (7.5, 7.5 - (12 / math.sqrt(3) - 0.5)), (7.5, 8), (0, 8)], closed=True)
model.revolve("hex_chamfer", "chamfer_sk", axis="Z", op="intersect", body="coupler")
with model.sketch("collar_sk", on="XZ") as s:
    s.polyline("collar_p", points=[(0, 7.5), (5.75, 7.5), (5.75, 17.7), (5.45, 18), (0, 18)], closed=True)
model.revolve("collar", "collar_sk", axis="Z", op="join", body="coupler")
model.cylinder("shaft_bore", radius=1.65, height=8, at=(0, 0, -1), direction=(0, 0, 1), op="cut", body="coupler")
model.cylinder("top_bore", radius=3, height=12, at=(0, 0, 7), direction=(0, 0, 1), op="cut", body="coupler")
model.cylinder("setscrew_hole", radius=1.65, height=7, at=(0, 0, 14), direction=(1, 0, 0), op="cut", body="coupler")
result = model.result()