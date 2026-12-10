from steve import Model
model = Model()
with model.sketch("plate_sk", on="XY") as s:
    s.line("dd_l1", (-5, 1.6), (-8.42685509, 0.984236901))
    s.line("dd_l2", (5, 1.6), (-5, 1.6))
    s.line("dd_l3", (8.42685509, 0.984236901), (5, 1.6))
    s.arc("dd_a4", (8.25, 0), 1, -79.813369024, 79.813369024)
    s.line("dd_l5", (5, -1.6), (8.42685509, -0.984236901))
    s.line("dd_l6", (-5, -1.6), (5, -1.6))
    s.line("dd_l7", (-8.42685509, -0.984236901), (-5, -1.6))
    s.arc("dd_a8", (-8.25, 0), 1, 100.186630976, 259.813369024)
model.extrude("plate", "plate_sk", distance=1, op="new", body="dird")
for i, x in enumerate([-8.25, 8.25]):
    model.cylinder(f"end_hole_{i}", radius=0.5, height=3, at=(x, 0, -1), direction=(0, 0, 1), op="cut", body="dird")
model.box("prong_pos", 10, 1, 3, at=(-5, 0.6, -3), centered=False, op="join", body="dird")
model.box("prong_neg", 10, 1, 3, at=(-5, -1.6, -3), centered=False, op="join", body="dird")
model.cylinder("cross_hole", radius=0.5, height=4, at=(0, -2, -0.9), direction=(0, 1, 0), op="cut", body="dird")
result = model.result()