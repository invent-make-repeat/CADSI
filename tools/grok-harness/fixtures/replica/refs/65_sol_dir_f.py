from steve import Model
model = Model()
with model.sketch("plate_sk", on="XY") as s:
    s.line("df_l1", (7.4, 1.25), (-7.4, 1.25))
    s.arc("df_a2", (-7.4, 0), 1.25, 90, 270)
    s.line("df_l3", (-7.4, -1.25), (7.4, -1.25))
    s.arc("df_a4", (7.4, 0), 1.25, -90, 90)
model.extrude("plate", "plate_sk", distance=1, op="new", body="dirf")
for i, x in enumerate([-7.4, 7.4]):
    model.cylinder(f"end_hole_{i}", radius=0.5, height=3, at=(x, 0, -1), direction=(0, 0, 1), op="cut", body="dirf")
model.cylinder("peg", radius=0.5, height=3, at=(0, 0, -3), direction=(0, 0, 1), op="join", body="dirf")
result = model.result()