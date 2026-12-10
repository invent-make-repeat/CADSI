from steve import Model
model = Model()
with model.sketch("profile", on="XZ") as s:
    s.polyline("outline", [(1.5, 0), (5.75, 0), (5.75, 1), (5, 1), (5, 4), (1.5, 4)])
model.revolve("bearing", "profile", axis="Z", angle=360, op="new", body="bearing")
with model.sketch("shield_recesses", on="XZ") as s:
    s.rect("top_recess", (2.75, 3.8), (4, 4.5))
    s.rect("bottom_recess", (2.75, -0.5), (4, 0.2))
model.revolve("recesses", "shield_recesses", axis="Z", angle=360, op="cut", body="bearing")
result = model.result()
