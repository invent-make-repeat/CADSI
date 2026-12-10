from steve import Model
model = Model()
with model.sketch("flash_sk", on="XY") as s:
    s.line("fl_l1", (0, 0), (55, 0))
    s.line("fl_l2", (55, 0), (55, 10))
    s.line("fl_l3", (55, 10), (30, 10))
    s.line("fl_l4", (30, 10), (30, 5))
    s.line("fl_l5", (30, 5), (25, 5))
    s.line("fl_l6", (25, 5), (25, 10))
    s.line("fl_l7", (25, 10), (0, 10))
    s.line("fl_l8", (0, 10), (0, 0))
model.extrude("flash_plate", "flash_sk", distance=10, op="new", body="flash")
for i, x in enumerate([12.5, 42.5]):
    model.cylinder(f"hole_{i}", radius=1.25, height=12, at=(x, -1, 5), direction=(0, 1, 0), op="cut", body="flash")
result = model.result()