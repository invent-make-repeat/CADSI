from steve import Model
model = Model()
with model.sketch("tip_sk", on="XY") as s:
    s.polyline("tip_profile", [(0, 0), (16.6845502963, 14), (16.6845502963, 12), (21.6845502963, 12), (21.6845502963, 6), (26.6845502963, 6), (26.6845502963, 0)], closed=True)
model.revolve("tip", "tip_sk", axis="X", angle=360, op="new", body="tip")
with model.sketch("barrel_sk", on="XY") as s:
    s.rect("barrel_profile", (16.6845502963, 12), (186.6845502963, 15))
model.revolve("barrel", "barrel_sk", axis="X", angle=360, op="new", body="barrel")
with model.sketch("refill_sk", on="XY") as s:
    s.rect("refill_profile", (21.6845502963, 6), (111.6845502963, 9))
model.revolve("refill", "refill_sk", axis="X", angle=360, op="new", body="refill")
with model.sketch("ink_sk", on="XY") as s:
    s.rect("ink_profile", (29.1845502963, 0), (109.1845502963, 6))
model.revolve("ink", "ink_sk", axis="X", angle=360, op="new", body="ink")
with model.sketch("plug_sk", on="XY") as s:
    s.polyline("plug_profile", [(182.6845502963, 0), (182.6845502963, 12), (186.6845502963, 12), (186.6845502963, 15), (195.6845502963, 15), (198.6845502963, 12), (198.6845502963, 0)], closed=True)
model.revolve("plug", "plug_sk", axis="X", angle=360, op="new", body="plug")
with model.sketch("cap_sk", on="XY") as s:
    s.arc("cap_outer_dome", (-6.3154497037, 0), 18, 90, 180)
    s.line("cap_tip", (-24.3154497037, 0), (-21.3154497037, 0))
    s.arc("cap_inner_dome", (-6.3154497037, 0), 15, 90, 180)
    s.line("cap_inner", (-6.3154497037, 15), (55.6845502963, 15))
    s.line("cap_rim", (55.6845502963, 15), (55.6845502963, 18))
    s.line("cap_outer", (55.6845502963, 18), (-6.3154497037, 18))
model.revolve("cap", "cap_sk", axis="X", angle=360, op="new", body="cap")
with model.sketch("clip_sk", on="XY") as s:
    s.line("clip_leg_out", (-6.3154497037, 16.5), (-6.3154497037, 19.5))
    s.arc("clip_bend_out", (-1.8154497037, 19.5), 4.5, 90, 180)
    s.line("clip_top", (-1.8154497037, 24), (48.6845502963, 24))
    s.arc("clip_end", (48.6845502963, 22.5), 1.5, -90, 90)
    s.line("clip_under", (48.6845502963, 21), (-1.8154497037, 21))
    s.arc("clip_bend_in", (-1.8154497037, 19.5), 1.5, 90, 180)
    s.line("clip_leg_in", (-3.3154497037, 19.5), (-3.3154497037, 16.5))
    s.line("clip_foot", (-3.3154497037, 16.5), (-6.3154497037, 16.5))
model.revolve("clip_a", "clip_sk", axis="X", angle=15, op="join", body="cap")
model.revolve("clip_b", "clip_sk", axis="X", angle=-15, op="join", body="cap")
result = model.result()