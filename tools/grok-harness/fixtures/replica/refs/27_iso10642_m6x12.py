from steve import Model
import math

model = Model()

model.plane("tool_plane", on="XY", offset=-4.02)

with model.sketch("hex_sketch", on="tool_plane") as s:
    s.polygon("hex", center=(0, 0), radius=5/math.sqrt(3), sides=6, inscribed=True)

model.extrude("hex_tool", "hex_sketch", distance=5, op="new", body="hex_tool")

with model.sketch("point_sketch", on="XZ") as s:
    z0 = -4.02
    tan70 = math.tan(math.radians(70))
    z1 = z0 + 3.2 / tan70
    s.polyline("point_profile", [(0, z0), (3.2, z1), (3.2, 1), (0, 1)], closed=True)

model.revolve("point_tool", "point_sketch", axis="Z", angle=360, op="new", body="point_tool")

model.combine("socket_tool", target="hex_tool", tools=["point_tool"], op="intersect", keep_tools=False)

with model.sketch("screw_profile", on="XZ") as s:
    s.polyline("profile", [(0, -12), (2, -12), (3, -11), (3, -3.72), (6.5432, -0.1768), (6.47, 0), (0, 0)], closed=True)

model.revolve("screw", "screw_profile", axis="Z", angle=360, op="new", body="screw")

model.combine("socket", target="screw", tools=["hex_tool"], op="cut", keep_tools=False)

with model.sketch("flare_sketch", on="XZ") as s:
    s.polyline("flare_profile", [(0, -5/math.sqrt(3)), (1 + 5/math.sqrt(3), 1), (0, 1)], closed=True)

model.revolve("flare", "flare_sketch", axis="Z", angle=360, op="cut", body="screw")

result = model.result()
