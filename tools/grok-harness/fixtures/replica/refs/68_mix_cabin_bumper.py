from steve import Model
model = Model()
with model.sketch("bumper_sk", on="XY") as s:
    s.polyline("bumper_outline", [(0, 0), (90, 0), (90, 30), (85, 30), (85, 40), (5, 40), (5, 30), (0, 30)])
model.extrude("bumper_plate", "bumper_sk", distance=10, op="new", body="bumper")
with model.sketch("slots_sk", on="XY") as s:
    for i, x in enumerate([27.5, 37.5, 47.5, 57.5]):
        s.polyline(f"slot_{i}", [(x, 10), (x + 5, 10), (x + 5, 30), (x, 30)])
model.extrude("slots_cut", "slots_sk", distance=10, op="cut", body="bumper")
for i, (x, y) in enumerate([(30, 5), (60, 5), (10, 35), (80, 35)]):
    model.cylinder(f"hole_{i}", radius=1.25, height=12, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="bumper")
for i, x in enumerate([10, 80]):
    model.cylinder(f"recess_{i}", radius=5, height=3, at=(x, 10, 7.5), direction=(0, 0, 1), op="cut", body="bumper")
result = model.result()