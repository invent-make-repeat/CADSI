from steve import Model
import math
model = Model()
with model.sketch("profile", on="XZ") as s:
    s.polyline("outline", [(2.5, 0), (8.9, 0), (9, 0.1), (9, 0.9), (8.9, 1), (6.125, 1), (6.125, 7.5), (8.9, 7.5), (9, 7.6), (9, 8.4), (8.9, 8.5), (2.5, 8.5)], closed=True)
model.revolve("pulley", "profile", axis="Z", angle=360, body="pulley")
with model.sketch("rings", on="XZ") as s:
    s.rect("r1", (2.5, -0.125), (3, 0))
    s.rect("r2", (4, -0.125), (4.5, 0))
    s.rect("r3", (2.5, 8.5), (3, 8.625))
    s.rect("r4", (4, 8.5), (4.5, 8.625))
model.revolve("locating_rings", "rings", axis="Z", angle=360, op="join", body="pulley")
result = model.result()
print(model.summary())
