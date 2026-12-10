from steve import Model
import math

model = Model()

with model.sketch("support_profile", on="XY") as s:
    s.polyline("outline", [(-12, -6), (30, -6), (30, 0), (18, 0), (18, 27), (0, 27), (0, 0), (-12, 0)], closed=True)

model.extrude("support", "support_profile", distance=14, op="join", body="support")

model.cylinder("shaft_bore", radius=4, height=16, at=(9, 14, -1), direction=(0, 0, 1), op="cut")

model.cone("chamfer_top", radius1=4.0, radius2=4.2, height=0.2, at=(9, 14, 13.8), direction=(0, 0, 1), op="cut")

model.cone("chamfer_bottom", radius1=4.2, radius2=4.0, height=0.2, at=(9, 14, 0), direction=(0, 0, 1), op="cut")

model.cylinder("cbore", radius=3.5, height=4.25, at=(0.5, 21.75, 7), direction=(1, 0, 0), op="cut")

model.cone("chamfer_in", radius1=4.0, radius2=3.5, height=0.5, at=(0, 21.75, 7), direction=(1, 0, 0), op="cut")

model.cylinder("hole1", radius=2.0, height=4.75, at=(4.75, 21.75, 7), direction=(1, 0, 0), op="cut")

model.cylinder("hole2", radius=2.0, height=9.5, at=(9.5, 21.75, 7), direction=(1, 0, 0), op="cut")

model.cone("chamfer_out", radius1=2.0, radius2=2.2, height=0.2, at=(17.8, 21.75, 7), direction=(1, 0, 0), op="cut")

model.cylinder("mount_hole1", radius=2.75, height=6.5, at=(-6.75, -6.5, 7), direction=(0, 1, 0), op="cut")

model.cylinder("mount_hole2", radius=2.75, height=6.5, at=(24.75, -6.5, 7), direction=(0, 1, 0), op="cut")

model.box("clamp_slit", length=1, width=14, height=16, at=(9, 20, 7), centered=True, op="cut")

model.cylinder("screw_head", radius=3.5, height=4, at=(0, 21.75, 7), direction=(1, 0, 0), op="new", body="screw")

model.cone("screw_neck", radius1=1.999, radius2=2, height=0.2, at=(4, 21.75, 7), direction=(1, 0, 0), op="join", body="screw")

model.cylinder("screw_shank", radius=2, height=13.1, at=(4.2, 21.75, 7), direction=(1, 0, 0), op="join", body="screw")

model.cone("screw_tip", radius1=2, radius2=1.3, height=0.7, at=(17.3, 21.75, 7), direction=(1, 0, 0), op="join", body="screw")

with model.sketch("socket", on="YZ") as s:
    s.polygon("hex", center=(21.75, 7), radius=1.53, sides=6, inscribed=False, rotation=30)

model.extrude("socket_cut", "socket", distance=3.06, op="cut", body="screw", direction=(1,0,0))

model.fillet("head_round", edges='edge(screw_head.bottom|screw_head.side)', radius=0.0277)

model.cone("chamfer_mh1_front", radius1=3.25, radius2=2.75, height=0.5, at=(-6.75, -6, 7), direction=(0, 1, 0), op="cut", body="support")

model.cone("chamfer_mh2_front", radius1=3.25, radius2=2.75, height=0.5, at=(24.75, -6, 7), direction=(0, 1, 0), op="cut", body="support")

model.cone("chamfer_mh1_back", radius1=3.25, radius2=2.75, height=0.5, at=(-6.75, 0, 7), direction=(0, -1, 0), op="cut", body="support")

model.cone("chamfer_mh2_back", radius1=3.25, radius2=2.75, height=0.5, at=(24.75, 0, 7), direction=(0, -1, 0), op="cut", body="support")

result = model.result()
