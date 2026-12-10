from steve import Model
model = Model()
with model.sketch("ring_sk", on="XZ") as s:
    s.rect("ring", (6, -5), (16, 5))
model.revolve("bearing", "ring_sk", axis="Z", body="bearing")
with model.sketch("edge_chamfer_sk", on="XZ") as s:
    s.polyline("bore_top", [(6, 4.75), (6.5, 5.25), (6, 5.25)], closed=True)
    s.polyline("bore_bottom", [(6, -4.75), (6.5, -5.25), (6, -5.25)], closed=True)
    s.polyline("outer_top", [(15.5, 5.25), (16.25, 4.5), (16.25, 5.25)], closed=True)
    s.polyline("outer_bottom", [(15.5, -5.25), (16.25, -4.5), (16.25, -5.25)], closed=True)
model.revolve("edge_chamfers", "edge_chamfer_sk", axis="Z", op="cut", body="bearing")
with model.sketch("seal_sk", on="XZ") as s:
    s.polyline("seal_top", [(8, 5.25), (8.5, 4.75), (14.75, 4.75), (15.25, 5.25)], closed=True)
    s.polyline("seal_bottom", [(8, -5.25), (8.5, -4.75), (14.75, -4.75), (15.25, -5.25)], closed=True)
model.revolve("seal_cuts", "seal_sk", axis="Z", op="cut", body="bearing")
result = model.result()
