from steve import Model
model = Model()
with model.sketch("hex_sk", on="XY") as s:
    s.polygon("hex", (0, 0), 2.75, 6, inscribed=False, rotation=30)
model.extrude("hex_prism", "hex_sk", distance=2.6, op="new", body="nut")
with model.sketch("trim_profile", on="XZ") as s:
    s.polyline("trim_outline", points=[(0, 0), (2.75, 0), (3.175, 0.2454), (3.175, 2.3546), (2.75, 2.6), (0, 2.6)], closed=True)
model.revolve("corner_trim", "trim_profile", axis="Z", op="intersect", body="nut")
with model.sketch("bore_profile", on="XZ") as s:
    s.polyline("bore_outline", points=[(0, -1), (2.7, -1), (1.5, 0.2), (1.5, 3), (0, 3)], closed=True)
model.revolve("bore", "bore_profile", axis="Z", op="cut", body="nut")
with model.sketch("collar_profile", on="XZ") as s:
    s.line("collar_l1", (1.65, 3.36), (1.65, 2.6))
    s.line("collar_l2", (1.65, 2.6), (2.65, 2.6))
    s.line("collar_l3", (2.65, 2.6), (2.65, 3.36))
    s.arc("collar_top", (2.15, 3.36), 0.5, 0, 180)
model.revolve("collar", "collar_profile", axis="Z", op="join", body="nut")
with model.sketch("insert_profile", on="XZ") as s:
    s.rect("insert_rect", (1.45, 2.6), (1.75, 3.55))
model.revolve("insert_ring", "insert_profile", axis="Z", op="new", body="insert")
result = model.result()