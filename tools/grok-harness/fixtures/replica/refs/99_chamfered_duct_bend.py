from steve import Model
model = Model()
with model.sketch("duct_sk", on="XY") as s:
    s.polyline("duct_outer", [(3, 0), (352.5126265846, 0), (600, 247.4873734152), (600, 597), (200, 597), (200, 400), (3, 400)], closed=True)
model.extrude("duct_body", "duct_sk", distance=250, op="new", body="duct")
model.plane("flange_plane", on="XY", offset=-20)
with model.sketch("flange_sk", on="flange_plane") as s:
    s.rect("flange_inlet", (0, -20), (3, 420))
    s.rect("flange_outlet", (180, 597), (620, 600))
model.extrude("flanges", "flange_sk", distance=290, op="join", body="duct")
model.plane("bore_plane", on="XY", offset=2)
with model.sketch("bore_sk", on="bore_plane") as s:
    s.polyline("duct_bore", [(0, 2), (351.6841994598, 2), (598, 248.3158005399), (598, 600), (202, 600), (202, 398), (0, 398)], closed=True)
model.extrude("bore", "bore_sk", distance=246, op="cut", body="duct")
model.plane("jacket_plane", on="XY", offset=-25.4)
with model.sketch("jacket_sk", on="jacket_plane") as s:
    s.polyline("jacket_outer", [(0, -25.4), (363.0336510689, -25.4), (625.4, 236.9663489309), (625.4, 600), (174.6, 600), (174.6, 425.4), (0, 425.4)], closed=True)
model.extrude("jacket_body", "jacket_sk", distance=300.8, op="new", body="jacket")
with model.sketch("jacket_duct_sk", on="XY") as s:
    s.polyline("jacket_duct_space", [(3, 0), (352.5126265846, 0), (600, 247.4873734152), (600, 597), (200, 597), (200, 400), (3, 400)], closed=True)
model.extrude("jacket_duct_cut", "jacket_duct_sk", distance=250, op="cut", body="jacket")
with model.sketch("jacket_flange_sk", on="flange_plane") as s:
    s.rect("jacket_flange_inlet", (0, -20), (3, 420))
    s.rect("jacket_flange_outlet", (180, 597), (620, 600))
model.extrude("jacket_flange_cut", "jacket_flange_sk", distance=290, op="cut", body="jacket")
result = model.result()