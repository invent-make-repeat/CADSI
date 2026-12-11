from steve import Model
model = Model()
with model.sketch("housing_sk", on="XY") as s:
    s.polyline("housing_outline", [(0, -5.6), (7.5, -5.6), (7.5, 0), (0, 0)], closed=True)
model.extrude("housing", "housing_sk", distance=7, op="new", body="housing")
for name, z0, h, rects in [("cavity", 1.5, 5.5, [(0.8, 6.7, -4.8, -0.8)]), ("back_slot", 4, 3, [(2, 5.5, -0.8, 1)]), ("side_notch", 5, 2, [(-1, 0.8, -1.6, -0.8), (6.7, 8.5, -1.6, -0.8)])]:
    model.plane(f"{name}_plane", on="XY", offset=z0)
    with model.sketch(f"{name}_sk", on=f"{name}_plane") as s:
        for i, (x0, x1, y0, y1) in enumerate(rects):
            s.polyline(f"{name}_{i}", [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], closed=True)
    model.extrude(name, f"{name}_sk", distance=h, op="cut", body="housing")
model.plane("pin_plane", on="XZ", offset=2.04)
for name, x0 in [("pin_a", 2.48), ("pin_b", 5.02)]:
    with model.sketch(f"{name}_sk", on="pin_plane") as s:
        s.polyline(f"{name}_profile", [(x0 - 0.25, -2.9), (x0 - 0.15, -3), (x0 + 0.15, -3), (x0 + 0.25, -2.9), (x0 + 0.25, 6.9), (x0 + 0.15, 7), (x0 - 0.15, 7), (x0 - 0.25, 6.9)], closed=True)
    model.extrude(name, f"{name}_sk", distance=0.5, op="new", body=name)
with model.sketch("pin_side_sk", on="YZ") as s:
    s.polyline("pin_side_profile", [(-2.54, -2.9), (-2.44, -3), (-2.14, -3), (-2.04, -2.9), (-2.04, 6.9), (-2.14, 7), (-2.44, 7), (-2.54, 6.9)], closed=True)
for name in ("pin_a", "pin_b"):
    model.extrude(f"{name}_side", "pin_side_sk", distance=20, both=True, op="intersect", body=name)
model.combine("pins_join", "housing", ["pin_a", "pin_b"], op="join")
result = model.result()