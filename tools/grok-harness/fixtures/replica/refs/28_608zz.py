from steve import Model
model = Model()
with model.sketch("ring_sk", on="XZ") as s:
    s.rect("ring", (4, -3.5), (11, 3.5))
model.revolve("bearing", "ring_sk", axis="Z", body="bearing")
with model.sketch("outer_chamfer_sk", on="XZ") as s:
    s.polyline("top_chamfer", [(10.75, 3.5), (11.25, 3.5), (11.25, 3), (11, 3.25)], closed=True)
    s.polyline("bottom_chamfer", [(10.75, -3.5), (11.25, -3.5), (11.25, -3), (11, -3.25)], closed=True)
model.revolve("outer_chamfers", "outer_chamfer_sk", axis="Z", op="cut", body="bearing")
with model.sketch("shield_sk", on="XZ") as s:
    s.polyline("shield_top", [(6.25, 3.75), (6.75, 3.25), (9, 3.25), (9.5, 3.75)], closed=True)
    s.polyline("shield_bottom", [(6.25, -3.75), (6.75, -3.25), (9, -3.25), (9.5, -3.75)], closed=True)
model.revolve("shield_recesses", "shield_sk", axis="Z", op="cut", body="bearing")
result = model.result()
