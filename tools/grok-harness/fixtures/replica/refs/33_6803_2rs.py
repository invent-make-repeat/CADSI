from steve import Model
model = Model()
with model.sketch("ring_sk", on="XZ") as s:
    s.rect("ring", (8.5, -2.5), (13, 2.5))
model.revolve("bearing", "ring_sk", axis="Z", body="bearing")
with model.sketch("edge_chamfer_sk", on="XZ") as s:
    s.polyline("bore_top", [(8.5, 2.25), (8.75, 2.5), (8.5, 2.5)], closed=True)
    s.polyline("bore_bottom", [(8.5, -2.25), (8.75, -2.5), (8.5, -2.5)], closed=True)
    s.polyline("outer_top", [(12.75, 2.5), (13.25, 2), (13.25, 2.5)], closed=True)
    s.polyline("outer_bottom", [(12.75, -2.5), (13.25, -2), (13.25, -2.5)], closed=True)
model.revolve("edge_chamfers", "edge_chamfer_sk", axis="Z", op="cut", body="bearing")
with model.sketch("seal_sk", on="XZ") as s:
    s.polyline("seal_top", [(9.75, 2.5), (10, 2.25), (11.75, 2.25), (12, 2.5)], closed=True)
    s.polyline("seal_bottom", [(9.75, -2.5), (10, -2.25), (11.75, -2.25), (12, -2.5)], closed=True)
model.revolve("seal_recesses", "seal_sk", axis="Z", op="cut", body="bearing")
result = model.result()