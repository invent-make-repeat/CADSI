from steve import Model
model = Model()
with model.sketch("arch_sk", on="XY") as s:
    s.line("wa_l1", (0, 0), (15, 0))
    s.line("wa_l2", (15, 0), (15, 7))
    s.arc("wa_a3", (32.5, 7), 17.5, 0, 180)
    s.line("wa_l4", (50, 7), (50, 0))
    s.line("wa_l5", (50, 0), (60, 0))
    s.line("wa_l6", (60, 0), (60, 7))
    s.arc("wa_a7", (32.5, 7), 27.5, 0, 98.398185902)
    s.line("wa_l8", (28.483578081, 34.205116185), (0, 30))
    s.line("wa_l9", (0, 30), (0, 0))
model.extrude("arch_plate", "arch_sk", distance=5, op="new", body="arch")
for i, x in enumerate([7.5, 53.5]):
    model.cylinder(f"hole_{i}", radius=1.25, height=7, at=(x, 15, -1), direction=(0, 0, 1), op="cut", body="arch")
result = model.result()