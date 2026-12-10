from steve import Model
model = Model()
model.cylinder("disc", radius=30, height=4, at=(30, 30, 0), direction=(0, 0, 1), op="new", body="terminal")
model.cylinder("hang_hole", radius=4, height=6, at=(30, 54, -1), direction=(0, 0, 1), op="cut", body="terminal")
model.box("slot", 16, 4, 6, at=(36, 20, 2), centered=True, op="cut", body="terminal")
with model.sketch("arrow_sk", on="XY") as s:
    s.polyline("arrow", [(14, 38), (28, 33), (28, 29), (14, 24), (14, 28), (23, 31), (14, 34)])
model.extrude("arrow_cut", "arrow_sk", distance=8, both=True, op="cut", body="terminal")
result = model.result()