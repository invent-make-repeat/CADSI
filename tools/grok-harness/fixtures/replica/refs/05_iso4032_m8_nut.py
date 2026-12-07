from steve import Model
import math

model = Model()

with model.sketch("hex", on="XY") as s:
    s.polygon("p", center=(0, 0), radius=13 / math.sqrt(3), sides=6, inscribed=True, rotation=30.0)

model.extrude("prism", "hex", distance=6.5, both=False)

with model.sketch("chamfer_profile", on="XZ") as s:
    s.polyline("profile", points=[(0, 0), (6.5, 0), (7.5, 0.57735), (7.5, 5.92265), (6.5, 6.5), (0, 6.5)], closed=True)

model.revolve("chamfer", "chamfer_profile", axis="Z", op="intersect")

model.hole("nut_hole", on="prism.end", points=[(0, 0)], diameter=8, depth=None)

model.chamfer("top_chamfer", "edge(prism.end|nut_hole.wall(0))", 0.5, angle=45)

model.chamfer("bottom_chamfer", "edge(prism.start|nut_hole.wall(0))", 0.5, angle=45)

result = model.result()
