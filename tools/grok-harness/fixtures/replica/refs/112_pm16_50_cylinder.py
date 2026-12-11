from steve import Model
model = Model()
with model.sketch("barrel_sk", on="XY") as s:
    s.polyline("barrel_profile", [(28.5, 8), (110.5, 8), (110.5, 8.635), (28.5, 8.635)], closed=True)
model.revolve("barrel", "barrel_sk", axis="X", angle=360, op="new", body="barrel")
with model.sketch("cap_rear_sk", on="XY") as s:
    s.polyline("cap_rear_profile", [(0, 0), (0, 7.7113248654), (0.5, 8), (13.807179677, 8), (14.5, 6.8), (14.5, 6.65), (16.5, 6.65), (16.5, 7.8845299462), (16.7, 8), (18, 8), (18, 9.5), (27, 9.5), (27, 8.5), (28.5, 8.5), (28.5, 8.1), (34, 8.1), (34, 0)], closed=True)
model.revolve("cap_rear", "cap_rear_sk", axis="X", angle=360, op="new", body="cap_rear")
model.box("wrench_flat_top", 23.2, 30, 10, at=(-1, -15, 6), centered=False, op="cut", body="cap_rear")
model.box("wrench_flat_bottom", 23.2, 30, 10, at=(-1, -15, -16), centered=False, op="cut", body="cap_rear")
model.box("rear_port_flat", 40, 10, 30, at=(-1, 8.5, -15), centered=False, op="cut", body="cap_rear")
model.cylinder("rear_port", radius=2.15, height=15, at=(23, -1.5, 0), direction=(0, 1, 0), op="cut", body="cap_rear")
model.cone("rear_port_chamfer", radius1=2.65, radius2=2.15, height=0.2886751346, at=(23, 8.5, 0), direction=(0, -1, 0), op="cut", body="cap_rear")
model.cylinder("cross_hole", radius=3, height=20, at=(13.2, 0, -10), direction=(0, 0, 1), op="cut", body="cap_rear")
with model.sketch("cap_front_sk", on="XY") as s:
    s.polyline("cap_front_profile", [(105, 3), (105, 8.1), (110.5, 8.1), (110.5, 8.5), (112, 8.5), (112, 9.3), (112.2, 9.5), (120.8, 9.5), (121, 9.3), (121, 8), (122.3, 8), (122.5, 7.8845299462), (122.5, 6.65), (124.5, 6.65), (124.5, 6.8), (125.192820323, 8), (138.5, 8), (139, 7.5), (139, 3.5), (138.5, 3)], closed=True)
model.revolve("cap_front", "cap_front_sk", axis="X", angle=360, op="new", body="cap_front")
model.box("front_port_flat", 15, 10, 30, at=(110, 8.5, -15), centered=False, op="cut", body="cap_front")
model.cylinder("front_port", radius=2.15, height=15, at=(116, 0, 0), direction=(0, 1, 0), op="cut", body="cap_front")
model.cone("front_port_chamfer", radius1=2.65, radius2=2.15, height=0.2886751346, at=(116, 8.5, 0), direction=(0, -1, 0), op="cut", body="cap_front")
with model.sketch("rod_sk", on="XY") as s:
    s.polyline("rod_profile", [(34, 0), (34, 8), (55, 8), (55, 3), (140, 3), (140, 2.98), (142.1345446129, 2.98), (143, 2.665), (143.335, 3), (158.5, 3), (159, 2.5), (159, 0)], closed=True)
model.revolve("rod", "rod_sk", axis="X", angle=360, op="new", body="rod")
with model.sketch("rod_flats_sk", on="XZ") as s:
    s.polyline("rod_flat_top", [(140, 2.98), (140.5, 2.5), (143, 2.5), (143, 4), (140, 4)], closed=True)
    s.polyline("rod_flat_bottom", [(140, -2.98), (140, -4), (143, -4), (143, -2.5), (140.5, -2.5)], closed=True)
model.extrude("rod_flats", "rod_flats_sk", distance=20, both=True, op="cut", body="rod")
result = model.result()