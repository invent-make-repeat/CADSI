from steve import Model
model = Model()
with model.sketch("housing_sk", on="YZ") as s:
    s.polyline("housing_outline", [(-41, 0), (-17.6, 0), (-17.6, 1.2), (17.6, 1.2), (17.6, 0), (41, 0), (41, 48.5), (22.5, 48.5), (22.5, 64.5), (-22.5, 64.5), (-22.5, 48.5), (-41, 48.5)], closed=True)
model.extrude("housing_base", "housing_sk", distance=18, both=True, op="new", body="housing")
model.cylinder("term_hole_a", radius=4, height=8, at=(0, 34, 41.5), direction=(0, 0, 1), op="cut", body="housing")
model.cylinder("term_hole_b", radius=4, height=8, at=(0, -34, 41.5), direction=(0, 0, 1), op="cut", body="housing")
model.plane("cavity_plane", on="XY", offset=34)
with model.sketch("cavity_sk", on="cavity_plane") as s:
    s.rect("cavity_a", (-3.75, 27), (3.75, 42))
    s.rect("cavity_b", (-3.75, -42), (3.75, -27))
model.extrude("term_cavities", "cavity_sk", distance=7.5, op="cut", body="housing")
model.plane("slot_plane", on="XY", offset=-1)
with model.sketch("clip_slot_sk", on="slot_plane") as s:
    s.rect("clip_slot", (-4.5, -42), (4.5, -24))
model.extrude("clip_slot_cut", "clip_slot_sk", distance=4, op="cut", body="housing")
model.plane("toggle_plane", on="XY", offset=58.5)
with model.sketch("toggle_recess_sk", on="toggle_plane") as s:
    s.rect("toggle_recess", (-6.5, -16), (6.5, 2))
model.extrude("toggle_recess_cut", "toggle_recess_sk", distance=7, op="cut", body="housing")
model.plane("label_plane", on="XY", offset=63.5)
with model.sketch("label_recess_sk", on="label_plane") as s:
    s.rect("label_recess", (-3, 6.5), (3, 9.5))
model.extrude("label_recess_cut", "label_recess_sk", distance=2, op="cut", body="housing")
model.plane("toggle_front", on="XZ", offset=4)
with model.sketch("toggle_xz_sk", on="toggle_front") as s:
    s.line("tx_bot", (-5.25, 58.5), (5.25, 58.5))
    s.line("tx_right", (5.25, 58.5), (5.25, 71))
    s.arc("tx_round_r", (4.25, 71), 1, 0, 90)
    s.line("tx_top", (4.25, 72), (-4.25, 72))
    s.arc("tx_round_l", (-4.25, 71), 1, 90, 180)
    s.line("tx_left", (-5.25, 71), (-5.25, 58.5))
model.extrude("toggle_body", "toggle_xz_sk", distance=6, op="new", body="toggle")
with model.sketch("toggle_yz_sk", on="YZ") as s:
    s.line("ty_bot", (-10, 58.5), (-4, 58.5))
    s.line("ty_right", (-4, 58.5), (-4, 71))
    s.arc("ty_round_r", (-5, 71), 1, 0, 90)
    s.line("ty_top", (-5, 72), (-9, 72))
    s.arc("ty_round_l", (-9, 71), 1, 90, 180)
    s.line("ty_left", (-10, 71), (-10, 58.5))
model.extrude("toggle_side", "toggle_yz_sk", distance=20, both=True, op="intersect", body="toggle")
with model.sketch("clip_sk", on="XY") as s:
    s.rect("clip_rect", (-4.5, -42.5), (4.5, -24))
model.extrude("clip_body", "clip_sk", distance=3, op="new", body="clip")
with model.sketch("clip_notch_sk", on="slot_plane") as s:
    s.rect("clip_notch", (-2, -43), (2, -41))
model.extrude("clip_notch_cut", "clip_notch_sk", distance=3, op="cut", body="clip")
model.cylinder("screw_a", radius=3.25, height=5, at=(0, 34, 41.5), direction=(0, 0, 1), op="new", body="screw_a")
model.cylinder("screw_b", radius=3.25, height=5, at=(0, -34, 41.5), direction=(0, 0, 1), op="new", body="screw_b")
model.plane("slot_head_plane", on="XY", offset=45)
with model.sketch("sa_slot1_sk", on="slot_head_plane") as s:
    s.rect("sa_slot1", (-0.4, 30), (0.4, 38))
model.extrude("sa_slot1_cut", "sa_slot1_sk", distance=2, op="cut", body="screw_a")
with model.sketch("sa_slot2_sk", on="slot_head_plane") as s:
    s.rect("sa_slot2", (-4, 33.6), (4, 34.4))
model.extrude("sa_slot2_cut", "sa_slot2_sk", distance=2, op="cut", body="screw_a")
with model.sketch("sb_slot1_sk", on="slot_head_plane") as s:
    s.rect("sb_slot1", (-0.4, -38), (0.4, -30))
model.extrude("sb_slot1_cut", "sb_slot1_sk", distance=2, op="cut", body="screw_b")
with model.sketch("sb_slot2_sk", on="slot_head_plane") as s:
    s.rect("sb_slot2", (-4, -34.4), (4, -33.6))
model.extrude("sb_slot2_cut", "sb_slot2_sk", distance=2, op="cut", body="screw_b")
result = model.result()