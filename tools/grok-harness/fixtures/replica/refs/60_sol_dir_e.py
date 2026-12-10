from steve import Model
model = Model()
model.box("plate", 10, 5.8, 1.2, at=(-5, -2.9, 0), centered=False, op="new", body="dire")
model.box("prong_pos", 5, 1.2, 5, at=(-2.5, 1.7, -5), centered=False, op="join", body="dire")
model.box("prong_neg", 5, 1.2, 5, at=(-2.5, -2.9, -5), centered=False, op="join", body="dire")
for i, x in enumerate([-2, 2]):
    model.cylinder(f"stud_{i}", radius=1, height=2, at=(x, 0, 1.2), direction=(0, 0, 1), op="join", body="dire")
model.cylinder("cross_hole", radius=0.5, height=8, at=(0, -4, -2.9), direction=(0, 1, 0), op="cut", body="dire")
result = model.result()