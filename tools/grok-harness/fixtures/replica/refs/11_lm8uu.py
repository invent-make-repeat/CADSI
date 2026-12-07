from steve import Model
import math

model = Model()

model.cylinder("shell", radius=15/2, height=24, at=(0, -12, 0), direction=(0, 1, 0), body="shell")

model.cylinder("inner", radius=12.4/2, height=24.1, at=(0, -12.05, 0), direction=(0, 1, 0), op="cut", body="shell")

model.chamfer("outer_chamfer", ["edge(shell.side|shell.top)", "edge(shell.side|shell.bottom)"], 0.25, angle=45)

model.cylinder("sleeve", radius=12.4/2, height=22.4, at=(0, -11.2, 0), direction=(0, 1, 0), op="new", body="sleeve")
model.cylinder("sleeve_inner", radius=4, height=22.4, at=(0, -11.2, 0), direction=(0, 1, 0), op="cut", body="sleeve")

with model.sketch("groove1_profile", on="XY") as s:
    s.rect("groove1", (6.7, 7.6), (7.6, 8.8))
model.revolve("groove1", "groove1_profile", axis="Y", angle=360, op="cut", body="shell")

with model.sketch("groove2_profile", on="XY") as s:
    s.rect("groove2", (6.7, -8.8), (7.6, -7.6))
model.revolve("groove2", "groove2_profile", axis="Y", angle=360, op="cut", body="shell")

result = model.result()
