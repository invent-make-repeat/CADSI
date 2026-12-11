from steve import Model
import math
model = Model()
with model.sketch("housing_sk", on="XZ") as s:
    s.polyline("housing_profile", [(0, 0), (8.7, 0), (9.5, 3.4), (8.8, 3.4), (8.8, 14.5), (11.5, 14.5), (11.5, 15), (10, 16.5), (8.5, 16.5), (8.5, 16), (0, 16)], closed=True)
model.revolve("housing", "housing_sk", axis="Z", angle=360, op="new", body="housing")
model.plane("barrel_plane", on="XY", offset=3.4)
with model.sketch("flats_sk", on="barrel_plane") as s:
    s.polyline("flat_pos", [(8, -5), (10, -5), (10, 5), (8, 5)], closed=True)
    s.polyline("flat_neg", [(-10, -5), (-8, -5), (-8, 5), (-10, 5)], closed=True)
model.extrude("side_flats", "flats_sk", distance=7, op="cut", body="housing")
with model.sketch("rib_sk", on="barrel_plane") as s:
    s.polyline("rib", [(-1, 8), (1, 8), (1, 10.7), (-1, 10.7)], closed=True)
model.extrude("key_rib", "rib_sk", distance=11.1, op="join", body="housing")
model.cylinder("rib_hole", radius=0.95, height=4, at=(0, 10.7, 13.5), direction=(0, -1, 0), op="cut", body="housing")
model.plane("boss_plane", on="XY", offset=-1)
with model.sketch("boss_sk", on="boss_plane") as s:
    for i, (x0, x1) in enumerate([(0.5, 1.15), (-1.15, -0.5), (-6.6, -5.95), (-8.25, -7.6), (5.95, 6.6), (7.6, 8.25)]):
        s.polyline(f"boss_{i}", [(x0, -2.4), (x1, -2.4), (x1, 2.4), (x0, 2.4)], closed=True)
model.extrude("bosses", "boss_sk", distance=1, op="join", body="housing")
with model.sketch("clip_left_sk", on="XZ") as s:
    s.polyline("clip_left_profile", [(-8.25, 3.4), (-9.0, 3.4), (-11.0599089041, 10.4), (-9.05, 15), (-8.3, 15), (-10.3099089041, 10.4)], closed=True)
model.extrude("clip_left", "clip_left_sk", distance=2, both=True, op="new", body="clip_left")
with model.sketch("clip_right_sk", on="XZ") as s:
    s.polyline("clip_right_profile", [(8.25, 3.4), (9.0, 3.4), (11.0599089041, 10.4), (9.05, 15), (8.3, 15), (10.3099089041, 10.4)], closed=True)
model.extrude("clip_right", "clip_right_sk", distance=2, both=True, op="new", body="clip_right")
for name, x0 in [("pin_a", 0), ("pin_b", -7.1)]:
    with model.sketch(f"{name}_sk", on="XZ") as s:
        s.polyline(f"{name}_profile", [(x0 - 0.4, 0), (x0 + 0.4, 0), (x0 + 0.4, -7.6), (x0 + 0.2, -8.1), (x0 - 0.2, -8.1), (x0 - 0.4, -7.6)], closed=True)
    model.extrude(name, f"{name}_sk", distance=4.8, both=True, op="new", body=name)
with model.sketch("pin_tip_sk", on="YZ") as s:
    s.polyline("pin_tip_profile", [(-2.4, 0), (2.4, 0), (2.4, -7.1), (1.4, -8.1), (-1.4, -8.1), (-2.4, -7.1)], closed=True)
for name, x0 in [("pin_a", 0), ("pin_b", -7.1)]:
    model.extrude(f"{name}_tip", "pin_tip_sk", distance=20, both=True, op="intersect", body=name)
    model.cylinder(f"{name}_hole", radius=1, height=2, at=(x0 - 1, 0, -5.35), direction=(1, 0, 0), op="cut", body=name)
with model.sketch("rocker_sk", on="XZ") as s:
    s.line("rocker_bottom", (0.2588190451, 13.5340741737), (7.9862256554, 15.6046265345))
    s.line("rocker_side", (7.9862256554, 15.6046265345), (7.7274066103, 16.5705523608))
    s.arc("rocker_dome", (-25.2353739599, 5.1500114757), 34.8851495199, 19.1095520745, 54.8159851268)
    s.line("rocker_axis", (-5.1344002437, 33.6618425760), (0.2588190451, 13.5340741737))
model.revolve("rocker", "rocker_sk", axis=((0, 0, 14.5), (0.2588190451, 0, -0.9659258263)), angle=360, op="new", body="rocker")
model.cylinder("rocker_saddle", radius=45, height=20, at=(-12.5527236875, -10, 61.3474025750), direction=(0, 1, 0), op="cut", body="rocker")
result = model.result()