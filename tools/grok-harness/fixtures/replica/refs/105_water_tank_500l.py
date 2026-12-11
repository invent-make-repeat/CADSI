from steve import Model
import math
model = Model()
with model.sketch("tank_sk", on="XZ") as s:
    s.polyline("tank_profile", [(0, 0), (655, 0), (681.7585803204, 340), (760, 340), (760, 390), (140, 550), (0, 550)], closed=True)
model.revolve("tank", "tank_sk", axis="Z", angle=360, op="new", body="tank")
model.plane("pocket_plane", on="XY", offset=420)
with model.sketch("pocket_sk", on="pocket_plane") as s:
    for k in range(6):
        a = 60 * k
        s.arc(f"pocket_{k}_inner", (0, 0), 150, a - 20, a + 20)
        s.line(f"pocket_{k}_side_hi", (150 * math.cos(math.radians(a + 20)), 150 * math.sin(math.radians(a + 20))), (900 * math.cos(math.radians(a + 20)), 900 * math.sin(math.radians(a + 20))))
        s.arc(f"pocket_{k}_outer", (0, 0), 900, a - 20, a + 20)
        s.line(f"pocket_{k}_side_lo", (900 * math.cos(math.radians(a - 20)), 900 * math.sin(math.radians(a - 20))), (150 * math.cos(math.radians(a - 20)), 150 * math.sin(math.radians(a - 20))))
model.extrude("roof_pockets", "pocket_sk", distance=200, op="cut", body="tank")
result = model.result()