from steve import Model
model = Model()
with model.sketch("rear_cap_sk", on="XY") as s:
    s.rect("rear_cap_rect", (-21.15, -21.15), (21.15, 21.15))
model.extrude("rear_cap", "rear_cap_sk", distance=9.6)
model.plane("stator_plane", on="XY", offset=9.6)
with model.sketch("stator_sk", on="stator_plane") as s:
    s.polyline("stator_octagon", [(21, -13.75), (21, 13.75), (13.75, 21), (-13.75, 21), (-21, 13.75), (-21, -13.75), (-13.75, -21), (13.75, -21)], closed=True)
model.extrude("stator", "stator_sk", distance=22.75, op="join")
model.plane("front_cap_plane", on="XY", offset=32.35)
with model.sketch("front_cap_sk", on="front_cap_plane") as s:
    s.rect("front_cap_rect", (-21.15, -21.15), (21.15, 21.15))
model.extrude("front_cap", "front_cap_sk", distance=7.75, op="join")
model.cylinder("corner_round", radius=26.9173735717, height=42, at=(0, 0, -1), direction=(0, 0, 1), op="intersect")
with model.sketch("boss_sk", on="XZ") as s:
    s.polyline("boss_profile", [(5, 40.1), (11, 40.1), (11, 41.7), (10.6, 42.1), (5, 42.1)], closed=True)
model.revolve("pilot_boss", "boss_sk", axis="Z", angle=360, op="join")
model.cylinder("shaft", radius=2.5, height=20, at=(0, 0, 40.1), direction=(0, 0, 1), op="join")
model.plane("flat_plane", on="XY", offset=43.1)
with model.sketch("flat_sk", on="flat_plane") as s:
    s.rect("flat_rect", (-3, -3), (-2, 3))
model.extrude("d_flat", "flat_sk", distance=18, op="cut")
model.cylinder("front_hole_1", radius=1.225, height=5, at=(15.5, 15.5, 35.6), direction=(0, 0, 1), op="cut")
model.cylinder("front_hole_2", radius=1.225, height=5, at=(-15.5, 15.5, 35.6), direction=(0, 0, 1), op="cut")
model.cylinder("front_hole_3", radius=1.225, height=5, at=(-15.5, -15.5, 35.6), direction=(0, 0, 1), op="cut")
model.cylinder("front_hole_4", radius=1.225, height=5, at=(15.5, -15.5, 35.6), direction=(0, 0, 1), op="cut")
model.cylinder("rear_recess", radius=4.5, height=4, at=(0, 0, -1), direction=(0, 0, 1), op="cut")
model.cylinder("rear_hole_1", radius=1.5, height=4, at=(15.5, 15.5, -1), direction=(0, 0, 1), op="cut")
model.cylinder("rear_hole_2", radius=1.5, height=4, at=(-15.5, 15.5, -1), direction=(0, 0, 1), op="cut")
model.cylinder("rear_hole_3", radius=1.5, height=4, at=(-15.5, -15.5, -1), direction=(0, 0, 1), op="cut")
model.cylinder("rear_hole_4", radius=1.5, height=4, at=(15.5, -15.5, -1), direction=(0, 0, 1), op="cut")
result = model.result()