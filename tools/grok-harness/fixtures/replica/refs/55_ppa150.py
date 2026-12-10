from steve import Model
model = Model()
with model.sketch("base_sk", on="XY") as s:
    s.polyline("base_outline", [(-58, -65), (58, -65), (65, -58), (65, 58), (58, 65), (-58, 65), (-65, 58), (-65, -58)])
model.extrude("base_plate", "base_sk", distance=4, op="new", body="ppa")
for i, (x, y) in enumerate([(50, 50), (-50, 50), (-50, -50), (50, -50)]):
    model.cylinder(f"base_hole_{i}", radius=4, height=6, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="ppa")
model.cylinder("tube", radius=20, height=144, at=(0, 0, 3), direction=(0, 0, 1), op="join", body="ppa")
model.plane("top_plane", on="XY", offset=146)
with model.sketch("top_sk2", on="top_plane") as s:
    s.polyline("top_outline2", [(-43, -50), (43, -50), (50, -43), (50, 43), (43, 50), (-43, 50), (-50, 43), (-50, -43)])
model.extrude("top_plate", "top_sk2", distance=4, op="join", body="ppa")
for i, (x, y) in enumerate([(35, 35), (-35, 35), (-35, -35), (35, -35)]):
    model.cylinder(f"top_hole_{i}", radius=4, height=6, at=(x, y, 145), direction=(0, 0, 1), op="cut", body="ppa")
model.cylinder("cavity", radius=16, height=142, at=(0, 0, 4), direction=(0, 0, 1), op="cut", body="ppa")
result = model.result()