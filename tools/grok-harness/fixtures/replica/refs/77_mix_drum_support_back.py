from steve import Model
model = Model()
with model.sketch("back_sk", on="XY") as s:
    s.line("bk_l1", (0, 0), (0, 25))
    s.line("bk_l2", (0, 25), (16.642794824, 35))
    s.line("bk_l3", (16.642794824, 35), (33.357205176, 35))
    s.line("bk_l4", (33.357205176, 35), (50, 25))
    s.line("bk_l5", (50, 25), (50, 0))
    s.line("bk_l6", (50, 0), (0, 0))
model.extrude("back_plate", "back_sk", distance=10, op="new", body="back")
model.cylinder("centre_hole", radius=7.5, height=12, at=(25, 12.5, -1), direction=(0, 0, 1), op="cut", body="back")
for i, y in enumerate([5, 20]):
    model.cylinder(f"hole_{i}", radius=1.25, height=11, at=(-1, y, 5), direction=(1, 0, 0), op="cut", body="back")
    model.cylinder(f"hole_{i + 2}", radius=1.25, height=11, at=(51, y, 5), direction=(-1, 0, 0), op="cut", body="back")
result = model.result()