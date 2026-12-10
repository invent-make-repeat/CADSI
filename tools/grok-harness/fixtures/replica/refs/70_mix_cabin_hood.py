from steve import Model
model = Model()
model.box("hood_plate", 60, 35, 10, at=(0, 0, 0), centered=False, op="new", body="hood")
for i, y in enumerate([7.5, 27.5]):
    model.cylinder(f"hole_{i}", radius=1.25, height=11, at=(-1, y, 5), direction=(1, 0, 0), op="cut", body="hood")
    model.cylinder(f"hole_{i + 2}", radius=1.25, height=11, at=(61, y, 5), direction=(-1, 0, 0), op="cut", body="hood")
result = model.result()