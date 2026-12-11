from steve import Model
model = Model()
model.plane("duct_plane", on="XY", offset=-100)
with model.sketch("duct_sk", on="duct_plane") as s:
    s.rect("duct_outer", (2, -200), (998, 200))
model.extrude("duct_body", "duct_sk", distance=200, op="new", body="duct")
model.plane("flange_plane", on="XY", offset=-115)
with model.sketch("flange_sk", on="flange_plane") as s:
    s.rect("flange_inlet", (0, -215), (2, 215))
    s.rect("flange_outlet", (998, -215), (1000, 215))
model.extrude("flanges", "flange_sk", distance=230, op="join", body="duct")
model.plane("bore_plane", on="XY", offset=-98)
with model.sketch("bore_sk", on="bore_plane") as s:
    s.rect("bore_rect", (-1, -198), (1001, 198))
model.extrude("bore", "bore_sk", distance=196, op="cut", body="duct")
model.plane("jacket_plane", on="XY", offset=-125.4)
with model.sketch("jacket_sk", on="jacket_plane") as s:
    s.rect("jacket_outer", (0, -225.4), (1000, 225.4))
model.extrude("jacket_body", "jacket_sk", distance=250.8, op="new", body="jacket")
with model.sketch("jacket_duct_sk", on="duct_plane") as s:
    s.rect("jacket_duct_space", (2, -200), (998, 200))
model.extrude("jacket_duct_cut", "jacket_duct_sk", distance=200, op="cut", body="jacket")
with model.sketch("jacket_flange_sk", on="flange_plane") as s:
    s.rect("jacket_flange_inlet", (0, -215), (2, 215))
    s.rect("jacket_flange_outlet", (998, -215), (1000, 215))
model.extrude("jacket_flange_cut", "jacket_flange_sk", distance=230, op="cut", body="jacket")
with model.sketch("plate_sk", on="duct_plane") as s:
    s.rect("plate_rect", (998, -200), (1000, 200))
model.extrude("blank_plate_body", "plate_sk", distance=200, op="new", body="blank_plate")
with model.sketch("cap_sk", on="jacket_plane") as s:
    s.rect("cap_rect", (1000, -225.4), (1025.4, 225.4))
model.extrude("end_cap_body", "cap_sk", distance=250.8, op="new", body="end_cap")
result = model.result()