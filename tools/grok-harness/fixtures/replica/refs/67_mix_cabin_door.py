from steve import Model
model = Model()
with model.sketch("door_sk", on="XY") as s:
    s.line("dr_l1", (0, 0), (0, 70))
    s.line("dr_l2", (0, 70), (45, 70))
    s.line("dr_l3", (45, 70), (50.358983849, 45))
    s.line("dr_l4", (50.358983849, 45), (85, 40))
    s.line("dr_l5", (85, 40), (85, 0))
    s.line("dr_l6", (85, 0), (70, 0))
    s.line("dr_l7", (70, 0), (70, 7))
    s.arc("dr_a8", (52.5, 7), 17.5, 0, 180)
    s.line("dr_l9", (35, 7), (35, 0))
    s.line("dr_l10", (35, 0), (0, 0))
model.extrude("door_plate", "door_sk", distance=10, op="new", body="door")
with model.sketch("window_sk", on="XY") as s:
    s.polyline("window_outline", [(15, 45), (35, 45), (31.78460969, 60), (15, 60)])
model.extrude("window_cut", "window_sk", distance=10, op="cut", body="door")
for i, (x, y) in enumerate([(5, 5), (5, 35), (5, 65), (40, 65), (31.5, 15), (77.5, 15), (57.067773024, 38.979854836), (76.862639396, 36.122711978)]):
    model.cylinder(f"hole_{i}", radius=1.25, height=12, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="door")
model.cylinder("edge_hole", radius=1.25, height=6, at=(86, 35, 5), direction=(-1, 0, 0), op="cut", body="door")
result = model.result()