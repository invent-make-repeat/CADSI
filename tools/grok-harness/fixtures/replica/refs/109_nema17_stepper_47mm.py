from steve import Model
model = Model()
with model.sketch("rear_cap_sk", on="XY") as s:
    s.polyline("rear_cap_sq", [(-21.15, -21.15), (21.15, -21.15), (21.15, 21.15), (-21.15, 21.15)], closed=True)
model.extrude("rear_cap", "rear_cap_sk", distance=11.6, op="new", body="motor")
model.plane("front_cap_plane", on="XY", offset=36.35)
with model.sketch("front_cap_sk", on="front_cap_plane") as s:
    s.polyline("front_cap_sq", [(-21.15, -21.15), (21.15, -21.15), (21.15, 21.15), (-21.15, 21.15)], closed=True)
model.extrude("front_cap", "front_cap_sk", distance=10.65, op="join", body="motor")
model.cylinder("cap_round", radius=26.9173735717, height=49, at=(0, 0, -1), direction=(0, 0, 1), op="intersect", body="motor")
for i, (z0, h) in enumerate([(8.85, 2.75), (36.35, 2.5)]):
    model.plane(f"pocket_plane_{i}", on="XY", offset=z0)
    with model.sketch(f"pocket_sk_{i}", on=f"pocket_plane_{i}") as s:
        s.polyline(f"pocket_sq_{i}", [(-22, -22), (22, -22), (22, 22), (-22, 22)], closed=True)
    model.extrude(f"pocket_{i}", f"pocket_sk_{i}", distance=h, op="new" if i == 0 else "join", body="pocket")
model.cylinder("pocket_round", radius=25.2, height=49, at=(0, 0, -1), direction=(0, 0, 1), op="intersect", body="pocket")
model.combine("pocket_cut", "motor", ["pocket"], op="cut")
model.plane("stator_plane", on="XY", offset=8.85)
with model.sketch("stator_sk", on="stator_plane") as s:
    s.polyline("stator_sq", [(-21.1, -21.1), (21.1, -21.1), (21.1, 21.1), (-21.1, 21.1)], closed=True)
model.extrude("stator", "stator_sk", distance=30, op="new", body="stator")
model.cylinder("stator_round", radius=25.1, height=32, at=(0, 0, 8), direction=(0, 0, 1), op="intersect", body="stator")
model.combine("stator_join", "motor", ["stator"], op="join")
model.cylinder("front_recess", radius=16.15, height=1, at=(0, 0, 46.5), direction=(0, 0, 1), op="cut", body="motor")
for i, (x, y) in enumerate([(15.5, 15.5), (-15.5, 15.5), (-15.5, -15.5), (15.5, -15.5)]):
    model.cylinder(f"mount_hole_{i}", radius=1.5, height=5, at=(x, y, 42.5), direction=(0, 0, 1), op="cut", body="motor")
model.cylinder("pilot_boss", radius=11, height=2.5, at=(0, 0, 46.5), direction=(0, 0, 1), op="join", body="motor")
model.cylinder("shaft", radius=2.5, height=22, at=(0, 0, 49), direction=(0, 0, 1), op="join", body="motor")
model.plane("flat_plane", on="XY", offset=50)
with model.sketch("flat_sk", on="flat_plane") as s:
    s.polyline("flat_rect", [(2, -3), (3, -3), (3, 3), (2, 3)], closed=True)
model.extrude("d_flat", "flat_sk", distance=21, op="cut", body="motor")
model.cylinder("rear_recess", radius=3.4, height=4, at=(0, 0, -1), direction=(0, 0, 1), op="cut", body="motor")
result = model.result()