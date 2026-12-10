from steve import Model
model = Model()
model.box("roof_plate", 60, 45, 10, at=(0, 0, 0), centered=False, op="new", body="roof")
for i, (x, y) in enumerate([(15, 22.5), (30, 5), (45, 22.5)]):
    model.cylinder(f"top_{i}", radius=1.25, height=12, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="roof")
for i, y in enumerate([5, 40]):
    model.cylinder(f"hole_{i}", radius=1.25, height=11, at=(-1, y, 5), direction=(1, 0, 0), op="cut", body="roof")
    model.cylinder(f"hole_{i + 2}", radius=1.25, height=11, at=(61, y, 5), direction=(-1, 0, 0), op="cut", body="roof")
result = model.result()