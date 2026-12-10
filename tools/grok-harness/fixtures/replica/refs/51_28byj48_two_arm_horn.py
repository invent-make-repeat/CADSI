from steve import Model
model = Model()
with model.sketch("arm_sk", on="XY") as s:
    s.slot("arm", (-15, 0), (15, 0), 5)
model.extrude("arm_plate", "arm_sk", distance=2, op="new", body="horn")
model.cylinder("hub", radius=4, height=5, at=(0, 0, 2), direction=(0, 0, 1), op="join", body="horn")
for i, x in enumerate([-15, 15]):
    model.cylinder(f"arm_hole_{i}", radius=1, height=4, at=(x, 0, -1), direction=(0, 0, 1), op="cut", body="horn")
model.plane("shaft_plane", on="XY", offset=1)
with model.sketch("dd_sk", on="shaft_plane") as s:
    s.arc("dd_a0", (0, 0), 2.5, -36.869897646, 36.869897646)
    s.line("dd_l1", (2, 1.5), (-2, 1.5))
    s.arc("dd_a2", (0, 0), 2.5, 143.130102354, 216.869897646)
    s.line("dd_l3", (-2, -1.5), (2, -1.5))
model.extrude("shaft_bore", "dd_sk", distance=7, op="cut", body="horn")
result = model.result()