from steve import Model
import math

model = Model()

with model.sketch("screw_profile", on="XZ") as s:
    s.polyline("p", [(0, -20), (2.75, -20), (4, -18.75), (4, -0.2), (3.999, 0), (6.5, 0), (6.5, 8), (0, 8)], closed=True)

model.revolve("screw", "screw_profile", axis="Z", angle=360, body="screw")

model.fillet("fillet_top", "select(edges, '%CIRCLE and >Z')", 0.0277)

model.plane("socket_plane", on="XY", offset=1.94)

with model.sketch("socket", on="socket_plane") as s:
    s.polygon("hex", center=(0, 0), radius=3.4987, sides=6, inscribed=True, rotation=0.0)

model.extrude("socket_cut", "socket", distance=6.2, op="cut")

result = model.result()
