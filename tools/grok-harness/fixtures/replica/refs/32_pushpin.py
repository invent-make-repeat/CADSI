import math
from steve import Model

model = Model()

CX = (2.3**2 + 2.9**2 - 4.55**2) / (2 * (2.3 - 4.55))

with model.sketch("profile", on="XZ") as s:
    s.line("bore_top", (0, 0.85), (0.65, 0.85))
    s.line("bore_wall", (0.65, 0.85), (0.65, 0))
    s.line("underside", (0.65, 0), (4.55, 0))
    s.arc("dome", (CX, 0), 4.55 - CX, 0, math.degrees(math.atan2(2.9, 2.3 - CX)))
    s.line("neck", (2.3, 2.9), (1.7, 9.9))
    s.line("flare", (1.7, 9.9), (3.65, 10.8))
    s.line("rim", (3.65, 10.8), (3.65, 12.3))
    s.line("top", (3.65, 12.3), (0, 12.3))
    s.line("axis", (0, 12.3), (0, 0.85))

model.revolve("head", "profile", axis="Z", body="head")

with model.sketch("needle_profile", on="XZ") as s:
    s.polyline("needle_path", [(0, 0.85), (0.575, 0.85), (0.575, -6.6), (0.225, -10.15), (0, -10.15)], closed=True)

model.revolve("needle", "needle_profile", axis="Z", op="new", body="needle")

result = model.result()
