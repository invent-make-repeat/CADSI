from steve import Model
model = Model()
with model.sketch("barrel_sk", on="XY") as s:
    s.polyline("barrel_profile", [(39.5, 12.5), (122.5, 12.5), (122.5, 13.25), (39.5, 13.25)], closed=True)
model.revolve("barrel", "barrel_sk", axis="X", angle=360, op="new", body="barrel")
with model.sketch("cap_rear_sk", on="XY") as s:
    s.polyline("cap_rear_profile", [(0, 0), (0, 10.6360297657), (1, 11), (18.1360297657, 11), (18.5, 10), (18.5, 9.75), (20.5, 9.75), (20.5, 10.9272059531), (20.7, 11), (22, 11), (22, 14.9272059531), (22.2, 15), (37.3, 15), (37.5, 14.8), (37.5, 13.5), (39.5, 13.5), (39.5, 12.5), (45.5, 12.5), (45.5, 0)], closed=True)
model.revolve("cap_rear", "cap_rear_sk", axis="X", angle=360, op="new", body="cap_rear")
model.box("wrench_flat_top", 27.2, 40, 10, at=(-1, -20, 8), centered=False, op="cut", body="cap_rear")
model.box("wrench_flat_bottom", 27.2, 40, 10, at=(-1, -20, -18), centered=False, op="cut", body="cap_rear")
model.box("rear_port_flat", 50, 10, 40, at=(-1, 13.5, -20), centered=False, op="cut", body="cap_rear")
model.cylinder("rear_port", radius=4.25, height=19, at=(30, -4.5, 0), direction=(0, 1, 0), op="cut", body="cap_rear")
model.cone("rear_port_chamfer", radius1=4.75, radius2=4.25, height=0.5, at=(30, 13.5, 0), direction=(0, -1, 0), op="cut", body="cap_rear")
model.cylinder("cross_hole", radius=4, height=20, at=(14.2, 0, -10), direction=(0, 0, 1), op="cut", body="cap_rear")
model.cone("cross_hole_chamfer_top", radius1=4.2, radius2=4, height=0.2, at=(14.2, 0, 8), direction=(0, 0, -1), op="cut", body="cap_rear")
model.cone("cross_hole_chamfer_bottom", radius1=4.2, radius2=4, height=0.2, at=(14.2, 0, -8), direction=(0, 0, 1), op="cut", body="cap_rear")
with model.sketch("cap_front_sk", on="XY") as s:
    s.polyline("cap_front_profile", [(116.5, 5), (116.5, 12.5), (122.5, 12.5), (122.5, 13.5), (124.5, 13.5), (124.5, 14.8), (124.7, 15), (139.8, 15), (140, 14.9272059531), (140, 11), (141.3, 11), (141.5, 10.9272059531), (141.5, 9.75), (143.5, 9.75), (143.5, 10), (143.8639702343, 11), (161, 11), (162, 10.6360297657), (162, 5.5), (161.5, 5)], closed=True)
model.revolve("cap_front", "cap_front_sk", axis="X", angle=360, op="new", body="cap_front")
model.box("front_port_flat", 20, 10, 40, at=(122, 13.5, -20), centered=False, op="cut", body="cap_front")
model.cylinder("front_port", radius=4.25, height=15, at=(132, 0, 0), direction=(0, 1, 0), op="cut", body="cap_front")
model.cone("front_port_chamfer", radius1=4.75, radius2=4.25, height=0.5, at=(132, 13.5, 0), direction=(0, -1, 0), op="cut", body="cap_front")
with model.sketch("rod_sk", on="XY") as s:
    s.polyline("rod_profile", [(45.5, 0), (45.5, 12.5), (66.5, 12.5), (66.5, 5), (163, 5), (163, 4.96), (166.7361603871, 4.96), (168, 4.5), (168.5, 5), (189, 5), (190, 4), (190, 0)], closed=True)
model.revolve("rod", "rod_sk", axis="X", angle=360, op="new", body="rod")
with model.sketch("rod_flats_sk", on="XZ") as s:
    s.polyline("rod_flat_top", [(163, 4.96), (163.5, 4.5), (168, 4.5), (168, 7), (163, 7)], closed=True)
    s.polyline("rod_flat_bottom", [(163, -4.96), (163, -7), (168, -7), (168, -4.5), (163.5, -4.5)], closed=True)
model.extrude("rod_flats", "rod_flats_sk", distance=20, both=True, op="cut", body="rod")
result = model.result()