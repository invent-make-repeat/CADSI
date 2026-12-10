from steve import Model
import math

model = Model()

with model.sketch("plate_profile", on="XZ") as s:
    s.polyline("outline", [(-27.5, 0), (27.5, 0), (27.5, 20), (10, 60), (-10, 60), (-27.5, 20)], closed=True)

model.extrude("plate", "plate_profile", distance=4, op="new")

model.cylinder("hole1", radius=2.75, height=6, at=(-20, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole2", radius=2.75, height=6, at=(0, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole3", radius=2.75, height=6, at=(20, 1, 10), direction=(0, -1, 0), op="cut")
model.cylinder("hole4", radius=2.75, height=6, at=(0, 1, 30), direction=(0, -1, 0), op="cut")
model.cylinder("hole5", radius=2.75, height=6, at=(0, 1, 50), direction=(0, -1, 0), op="cut")

model.cone("chamfer1_top", radius1=3.25, radius2=2.75, height=0.5, at=(-20, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("chamfer1_bot", radius1=3.25, radius2=2.75, height=0.5, at=(-20, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("chamfer2_top", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("chamfer2_bot", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("chamfer3_top", radius1=3.25, radius2=2.75, height=0.5, at=(20, 0, 10), direction=(0, -1, 0), op="cut")
model.cone("chamfer3_bot", radius1=3.25, radius2=2.75, height=0.5, at=(20, -4, 10), direction=(0, 1, 0), op="cut")
model.cone("chamfer4_top", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 30), direction=(0, -1, 0), op="cut")
model.cone("chamfer4_bot", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 30), direction=(0, 1, 0), op="cut")
model.cone("chamfer5_top", radius1=3.25, radius2=2.75, height=0.5, at=(0, 0, 50), direction=(0, -1, 0), op="cut")
model.cone("chamfer5_bot", radius1=3.25, radius2=2.75, height=0.5, at=(0, -4, 50), direction=(0, 1, 0), op="cut")

result = model.result()
