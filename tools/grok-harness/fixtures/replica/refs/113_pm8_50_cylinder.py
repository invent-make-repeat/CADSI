from steve import Model
model = Model()
with model.sketch("barrel_sk", on="XY") as s:
    s.polyline("barrel_profile", [(22.2, 4), (97.8, 4), (97.8, 4.635), (22.2, 4.635)], closed=True)
model.revolve("barrel", "barrel_sk", axis="X", angle=360, op="new", body="barrel")
with model.sketch("cap_rear_sk", on="XY") as s:
    s.polyline("cap_rear_profile", [(0, 0), (0, 5), (1, 6), (8, 6), (9, 5), (9, 4.9), (11, 4.9), (11, 5.7), (11.3, 6), (12, 6), (12, 8), (20.7, 8), (20.7, 4.55), (22.2, 4.55), (22.2, 4.1), (26.4, 4.1), (26.4, 0)], closed=True)
model.revolve("cap_rear", "cap_rear_sk", axis="X", angle=360, op="new", body="cap_rear")
model.box("wrench_flat_top", 17.2, 20, 10, at=(-1, -10, 4), centered=False, op="cut", body="cap_rear")
model.box("wrench_flat_bottom", 17.2, 20, 10, at=(-1, -10, -14), centered=False, op="cut", body="cap_rear")
model.box("rear_port_flat", 30, 10, 20, at=(-1, 7, -10), centered=False, op="cut", body="cap_rear")
model.cylinder("rear_port", radius=2.15, height=15, at=(16.7, -1, 0), direction=(0, 1, 0), op="cut", body="cap_rear")
model.cone("rear_port_chamfer", radius1=2.65, radius2=2.15, height=0.5, at=(16.7, 7, 0), direction=(0, -1, 0), op="cut", body="cap_rear")
model.cylinder("cross_hole", radius=2, height=20, at=(10.2, 0, -10), direction=(0, 0, 1), op="cut", body="cap_rear")
model.cone("cross_hole_chamfer_top", radius1=2.2, radius2=2, height=0.2, at=(10.2, 0, 4), direction=(0, 0, -1), op="cut", body="cap_rear")
model.cone("cross_hole_chamfer_bottom", radius1=2.2, radius2=2, height=0.2, at=(10.2, 0, -4), direction=(0, 0, 1), op="cut", body="cap_rear")
with model.sketch("cap_front_sk", on="XY") as s:
    s.polyline("cap_front_profile", [(93.6, 2), (93.6, 4.1), (97.8, 4.1), (97.8, 4.55), (99.3, 4.55), (99.3, 7.7), (99.4091910703, 8), (107.7, 8), (108, 7.8908089297), (108, 6), (108.8, 6), (109, 5.8), (109, 4.9), (110.5, 4.9), (110.5, 5), (110.8639702343, 6), (119.2, 6), (120, 5.2), (120, 2.3), (119.7, 2)], closed=True)
model.revolve("cap_front", "cap_front_sk", axis="X", angle=360, op="new", body="cap_front")
model.box("front_port_flat", 11, 10, 20, at=(98, 7, -10), centered=False, op="cut", body="cap_front")
model.cylinder("front_port", radius=2.1, height=15, at=(103.3, 1, 0), direction=(0, 1, 0), op="cut", body="cap_front")
model.cone("front_port_chamfer", radius1=2.4, radius2=2.1, height=0.3, at=(103.3, 7, 0), direction=(0, -1, 0), op="cut", body="cap_front")
with model.sketch("rod_sk", on="XY") as s:
    s.polyline("rod_profile", [(26.4, 0), (26.4, 4), (43.6, 4), (43.6, 2), (135.5, 2), (136, 1.5), (136, 0)], closed=True)
model.revolve("rod", "rod_sk", axis="X", angle=360, op="new", body="rod")
result = model.result()