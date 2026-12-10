from steve import Model
model = Model()
with model.sketch("profile_sketch", on="XY") as s:
    s.polyline("outline", [(2, 50), (60, 50), (60, 4), (78, 4), (78, 0), (20, 0), (20, 46), (2, 46)])
model.extrude("profile", "profile_sketch", distance=10, body="profile")
model.cylinder("end1", radius=2, height=10, at=(78, 2, 0), direction=(0, 0, 1), op="join", body="profile")
model.cylinder("end2", radius=2, height=10, at=(2, 48, 0), direction=(0, 0, 1), op="join", body="profile")
with model.sketch("window_sketch", on="XY") as s:
    s.rect("window", (22, 2), (58, 48))
model.extrude("window_cut", "window_sketch", distance=10, op="cut", body="profile")
result = model.result()
