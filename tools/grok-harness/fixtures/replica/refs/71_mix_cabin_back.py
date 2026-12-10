from steve import Model
model = Model()
model.box("back_plate", 60, 50, 10, at=(0, 0, 0), centered=False, op="new", body="back")
with model.sketch("window_sk", on="XY") as s:
    s.polyline("window_outline", [(5, 31.75), (55, 31.75), (55, 41.75), (5, 41.75)])
model.extrude("window_cut", "window_sk", distance=10, op="cut", body="back")
model.cylinder("hole_0", radius=1.25, height=11, at=(15, -1, 5), direction=(0, 1, 0), op="cut", body="back")
model.cylinder("hole_1", radius=1.25, height=11, at=(45, -1, 5), direction=(0, 1, 0), op="cut", body="back")
model.cylinder("hole_2", radius=1.25, height=11, at=(61, 25, 5), direction=(-1, 0, 0), op="cut", body="back")
model.cylinder("hole_3", radius=1.519442, height=11, at=(-1, 25, 5), direction=(1, 0, 0), op="cut", body="back")
model.cylinder("hole_4", radius=1.25, height=9.25, at=(30, 51, 5), direction=(0, -1, 0), op="cut", body="back")
result = model.result()