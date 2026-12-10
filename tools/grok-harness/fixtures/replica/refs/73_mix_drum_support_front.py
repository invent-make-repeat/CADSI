from steve import Model
model = Model()
model.box("front_plate", 50, 30, 10, at=(0, 0, 0), centered=False, op="new", body="front")
model.cylinder("centre_hole", radius=7.5, height=12, at=(25, 17.5, -1), direction=(0, 0, 1), op="cut", body="front")
for i, y in enumerate([5, 25]):
    model.cylinder(f"hole_{i}", radius=1.25, height=11, at=(-1, y, 5), direction=(1, 0, 0), op="cut", body="front")
    model.cylinder(f"hole_{i + 2}", radius=1.25, height=11, at=(51, y, 5), direction=(-1, 0, 0), op="cut", body="front")
result = model.result()