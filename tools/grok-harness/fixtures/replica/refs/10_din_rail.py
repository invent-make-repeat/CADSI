from steve import Model
model = Model()
with model.sketch("rail_profile", on="YZ") as s:
    s.polyline("profile", [(-17.5, 7.5), (-12.5, 7.5), (-12.5, 1), (12.5, 1), (12.5, 7.5), (17.5, 7.5), (17.5, 6.5), (13.5, 6.5), (13.5, 0), (-13.5, 0), (-13.5, 6.5), (-17.5, 6.5)])
model.extrude("rail", "rail_profile", 100, direction=(1,0,0))
with model.sketch("slots", on="XY") as s:
    for i, x in enumerate([12.5, 37.5, 62.5, 87.5]):
        s.slot(f"slot{i+1}", (x-4.9, 0), (x+4.9, 0), 2.6)
model.extrude("slot_cuts", "slots", through_all=True, op="cut")
result = model.result()
