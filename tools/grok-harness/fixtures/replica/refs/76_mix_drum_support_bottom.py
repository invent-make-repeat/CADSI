from steve import Model
model = Model()
model.box("bottom_plate", 65, 50, 10, at=(0, 0, 0), centered=False, op="new", body="bottom")
for i, x in enumerate([15, 50]):
    model.cylinder(f"top_{i}", radius=1.25, height=12, at=(x, 25, -1), direction=(0, 0, 1), op="cut", body="bottom")
for i, x in enumerate([15, 50]):
    model.cylinder(f"hole_{i}", radius=1.25, height=11, at=(x, -1, 5), direction=(0, 1, 0), op="cut", body="bottom")
    model.cylinder(f"hole_{i + 2}", radius=1.25, height=11, at=(x, 51, 5), direction=(0, -1, 0), op="cut", body="bottom")
result = model.result()