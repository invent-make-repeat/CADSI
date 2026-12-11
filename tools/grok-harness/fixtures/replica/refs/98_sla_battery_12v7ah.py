from steve import Model
model = Model()
with model.sketch("case_sk", on="XY") as s:
    s.line("case_front", (1.5, 0), (149.5, 0))
    s.arc("case_corner_1", (149.5, 1.5), 1.5, 270, 360)
    s.line("case_right", (151, 1.5), (151, 63.5))
    s.arc("case_corner_2", (149.5, 63.5), 1.5, 0, 90)
    s.line("case_back", (149.5, 65), (1.5, 65))
    s.arc("case_corner_3", (1.5, 63.5), 1.5, 90, 180)
    s.line("case_left", (0, 63.5), (0, 1.5))
    s.arc("case_corner_4", (1.5, 1.5), 1.5, 180, 270)
model.extrude("case_body", "case_sk", distance=81, op="new", body="case")
model.plane("lid_plane", on="XY", offset=81)
with model.sketch("lid_sk", on="lid_plane") as s:
    s.line("lid_front", (1.5, 0), (149.5, 0))
    s.arc("lid_corner_1", (149.5, 1.5), 1.5, 270, 360)
    s.line("lid_right", (151, 1.5), (151, 63.5))
    s.arc("lid_corner_2", (149.5, 63.5), 1.5, 0, 90)
    s.line("lid_back", (149.5, 65), (1.5, 65))
    s.arc("lid_corner_3", (1.5, 63.5), 1.5, 90, 180)
    s.line("lid_left", (0, 63.5), (0, 1.5))
    s.arc("lid_corner_4", (1.5, 1.5), 1.5, 180, 270)
model.extrude("lid_body", "lid_sk", distance=13, op="new", body="lid")
model.plane("step_plane", on="XY", offset=90.1)
with model.sketch("step_sk", on="step_plane") as s:
    s.rect("step_rect", (-1, -1), (20, 66))
model.extrude("terminal_step", "step_sk", distance=5, op="cut", body="lid")
model.plane("label_plane", on="XY", offset=93.4)
with model.sketch("label_sk", on="label_plane") as s:
    s.rect("label_rect", (40, 8), (141, 57))
model.extrude("label_recess", "label_sk", distance=1, op="cut", body="lid")
with model.sketch("base_pos_sk", on="step_plane") as s:
    s.rect("base_pos_rect", (5, 49), (13, 55))
model.extrude("base_pos_body", "base_pos_sk", distance=1, op="new", body="base_pos")
with model.sketch("base_neg_sk", on="step_plane") as s:
    s.rect("base_neg_rect", (5, 10), (13, 16))
model.extrude("base_neg_body", "base_neg_sk", distance=1, op="new", body="base_neg")
model.plane("tab_pos_plane", on="XZ", offset=-52.4)
with model.sketch("tab_pos_sk", on="tab_pos_plane") as s:
    s.polyline("tab_pos_outline", [(6.65, 91.1), (11.35, 91.1), (11.35, 96.7), (10.55, 97.5), (7.45, 97.5), (6.65, 96.7)], closed=True)
model.extrude("tab_pos_body", "tab_pos_sk", distance=0.8, op="new", body="tab_pos")
with model.sketch("tab_pos_hole_sk", on="tab_pos_plane") as s:
    s.rect("tab_pos_hole", (8.25, 93.1), (9.75, 95.6))
model.extrude("tab_pos_hole_cut", "tab_pos_hole_sk", distance=2, both=True, op="cut", body="tab_pos")
model.plane("tab_neg_plane", on="XZ", offset=-13.4)
with model.sketch("tab_neg_sk", on="tab_neg_plane") as s:
    s.polyline("tab_neg_outline", [(6.65, 91.1), (11.35, 91.1), (11.35, 96.7), (10.55, 97.5), (7.45, 97.5), (6.65, 96.7)], closed=True)
model.extrude("tab_neg_body", "tab_neg_sk", distance=0.8, op="new", body="tab_neg")
with model.sketch("tab_neg_hole_sk", on="tab_neg_plane") as s:
    s.rect("tab_neg_hole", (8.25, 93.1), (9.75, 95.6))
model.extrude("tab_neg_hole_cut", "tab_neg_hole_sk", distance=2, both=True, op="cut", body="tab_neg")
result = model.result()