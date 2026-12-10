from steve import Model
import math

model = Model()

with model.sketch("plate_sketch", on="XZ") as s:
    s.polyline("outline", [(-50, 0), (10, 0), (10, 60), (-10, 60), (-50, 20)], closed=True)

model.extrude("plate", "plate_sketch", 4, direction=(0, -1, 0))

model.chamfer("chamfer", "select(edges, '>Y')", 0.5)

model.cylinder("hole1", radius=2.75, height=6, at=(0, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole2", radius=2.75, height=6, at=(-20, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole3", radius=2.75, height=6, at=(-40, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole4", radius=2.75, height=6, at=(0, 1, 30), direction=(0, -1, 0), op="cut")
model.cylinder("hole5", radius=2.75, height=6, at=(0, 1, 50), direction=(0, -1, 0), op="cut")

model.cone("countersink1a", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("countersink1b", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("countersink2a", radius1=3.25, radius2=2.75, height=0.5, at=(-20, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("countersink2b", radius1=3.25, radius2=2.75, height=0.5, at=(-20, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("countersink3a", radius1=3.25, radius2=2.75, height=0.5, at=(-40, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("countersink3b", radius1=3.25, radius2=2.75, height=0.5, at=(-40, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("countersink4a", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 30), direction=(0, -1, 0), op="cut")
model.cone("countersink4b", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 30), direction=(0, 1, 0), op="cut")
model.cone("countersink5a", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 50), direction=(0, -1, 0), op="cut")
model.cone("countersink5b", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 50), direction=(0, 1, 0), op="cut")

result = model.result()
