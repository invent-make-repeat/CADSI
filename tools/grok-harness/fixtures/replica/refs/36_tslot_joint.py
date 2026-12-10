from steve import Model
model = Model()
with model.sketch("outline", on="XY") as s:
    s.polyline("outline", [(0, 0), (20, 0), (20, 3), (3, 20), (0, 20)])
model.extrude("joint", "outline", distance=17, op="new", body="joint")
model.box("web_pocket", 27, 27, 13, at=(3, 3, 2), centered=False, op="cut", body="joint")
with model.sketch("slot_a_sk", on="YZ") as s:
    s.slot("slot_a", (8.5, 8.5), (11, 8.5), 3)
model.extrude("slot_a_cut", "slot_a_sk", distance=8, both=True, op="cut", body="joint")
with model.sketch("slot_b_sk", on="XZ") as s:
    s.slot("slot_b", (9, 8.5), (11.5, 8.5), 3)
model.extrude("slot_b_cut", "slot_b_sk", distance=8, both=True, op="cut", body="joint")
model.plane("nub_plane_a", on="YZ", offset=-0.75)
with model.sketch("nubs_a_sk", on="nub_plane_a") as s:
    s.slot("nub_a1", (2.875, 7.495), (2.875, 9.5), 0.875)
    s.slot("nub_a2", (17.875, 7.495), (17.875, 9.5), 0.875)
model.extrude("nubs_a", "nubs_a_sk", distance=0.75, op="join", body="joint")
with model.sketch("nubs_b_sk", on="XZ") as s:
    s.slot("nub_b1", (2.875, 7.495), (2.875, 9.5), 0.875)
    s.slot("nub_b2", (17.875, 7.495), (17.875, 9.5), 0.875)
model.extrude("nubs_b", "nubs_b_sk", distance=0.75, op="join", body="joint")
result = model.result()
