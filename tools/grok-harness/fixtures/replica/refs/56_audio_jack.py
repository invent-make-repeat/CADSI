from steve import Model
import math
model = Model()
model.box("housing", 12, 6.5, 5, at=(0, -6.5, 0), centered=False, op="new", body="jack")
for i, x in enumerate([0, 6.1, 9.7]):
    model.box(f"tab_pos_{i}", 1.4, 1.25, 0.2, at=(x, 0, 0), centered=False, op="join", body="jack")
for i, x in enumerate([1.7, 8.7]):
    model.box(f"tab_neg_{i}", 1.4, 1.25, 0.2, at=(x, -7.75, 0), centered=False, op="join", body="jack")
model.cylinder("barrel", radius=2.5, height=2, at=(12, -3.25, 2.5), direction=(1, 0, 0), op="join", body="jack")
model.cone("plug_bore", radius1=1.8 - 15 * math.tan(math.radians(1.5)), radius2=1.8 + math.tan(math.radians(1.5)), height=16, at=(-1, -3.25, 2.5), direction=(1, 0, 0), op="cut", body="jack")
result = model.result()