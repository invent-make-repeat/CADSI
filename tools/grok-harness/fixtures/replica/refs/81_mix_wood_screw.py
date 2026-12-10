from steve import Model
model = Model()
model.cylinder("screw_head", radius=2, height=1, at=(0, 0, 0), direction=(0, 0, 1), op="join", body="screw")
model.cylinder("screw_shank", radius=1.25, height=13, at=(0, 0, 1), direction=(0, 0, 1), op="join", body="screw")
result = model.result()