from steve import Model
model = Model()
model.cylinder("tire_body", radius=16.5, height=20, at=(0, 0, 0), direction=(0, 0, 1), op="join", body="tire")
model.cylinder("axle_pin", radius=2.5, height=12, at=(0, 0, -12), direction=(0, 0, 1), op="join", body="tire")
model.cylinder("top_recess", radius=10, height=3.5, at=(0, 0, 17.5), direction=(0, 0, 1), op="cut", body="tire")
result = model.result()