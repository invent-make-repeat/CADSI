from steve import Model
model = Model()
with model.sketch("rear_cap_sk", on="XY") as s:
    s.polyline("rear_cap_sq", [(-21.15, -21.15), (21.15, -21.15), (21.15, 21.15), (-21.15, 21.15)], closed=True)
model.extrude("rear_cap", "rear_cap_sk", distance=9.6, op="new", body="motor")
model.plane("front_cap_plane", on="XY", offset=18.6)
with model.sketch("front_cap_sk", on="front_cap_plane") as s:
    s.polyline("front_cap_sq", [(-21.15, -21.15), (21.15, -21.15), (21.15, 21.15), (-21.15, 21.15)], closed=True)
model.extrude("front_cap", "front_cap_sk", distance=7.75, op="join", body="motor")
model.cylinder("cap_round", radius=26.9173735717, height=30, at=(0, 0, -1), direction=(0, 0, 1), op="intersect", body="motor")
model.plane("stator_plane", on="XY", offset=9.6)
with model.sketch("stator_sk", on="stator_plane") as s:
    s.polyline("stator_oct", [(21, -13.75), (21, 13.75), (13.75, 21), (-13.75, 21), (-21, 13.75), (-21, -13.75), (-13.75, -21), (13.75, -21)], closed=True)
model.extrude("stator", "stator_sk", distance=9, op="new", body="stator")
model.combine("stator_join", "motor", ["stator"], op="join")
model.cylinder("pilot_boss", radius=11, height=2, at=(0, 0, 26.35), direction=(0, 0, 1), op="join", body="motor")
model.cylinder("boss_recess", radius=5, height=3, at=(0, 0, 26.35), direction=(0, 0, 1), op="cut", body="motor")
model.cylinder("shaft", radius=2.5, height=20, at=(0, 0, 26.35), direction=(0, 0, 1), op="join", body="motor")
model.box("d_flat", 1, 6, 18, at=(-3, -3, 29.35), centered=False, op="cut", body="motor")
for i, (x, y) in enumerate([(15.5, 15.5), (15.5, -15.5), (-15.5, -15.5)]):
    model.cylinder(f"front_hole_{i}", radius=1.225, height=5, at=(x, y, 21.85), direction=(0, 0, 1), op="cut", body="motor")
model.cylinder("front_hole_3", radius=1.225, height=4.6, at=(-15.5, 15.5, 22.25), direction=(0, 0, 1), op="cut", body="motor")
model.cone("front_hole_3_bottom", radius1=0.825, radius2=1.225, height=0.4, at=(-15.5, 15.5, 21.85), direction=(0, 0, 1), op="cut", body="motor")
for i, (x, y) in enumerate([(15.5, 15.5), (15.5, -15.5), (-15.5, -15.5), (-15.5, 15.5)]):
    model.cylinder(f"rear_hole_{i}", radius=1.5, height=4, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="motor")
model.cylinder("rear_recess", radius=4.5, height=4, at=(0, 0, -1), direction=(0, 0, 1), op="cut", body="motor")
model.box("conn_shell", 5.85, 15, 6.1, at=(21, -7.5, 3.6), centered=False, op="join", body="motor")
model.box("conn_cavity", 5.6, 13, 3.7, at=(22.25, -6.5, 4.8), centered=False, op="cut", body="motor")
model.box("conn_key", 5.6, 6.454753425, 2, at=(22.25, -3.2273767125, 8.5), centered=False, op="cut", body="motor")
for i, y in enumerate([-5.3, -3.3, -1.3, 0.7, 2.7, 4.7]):
    model.box(f"pin_{i}", 3.9, 0.5, 0.5, at=(22.25, y, 6.65), centered=False, op="join", body="motor")
result = model.result()