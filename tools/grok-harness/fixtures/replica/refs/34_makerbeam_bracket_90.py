from steve import Model
model = Model()

with model.sketch("outline", on="XY") as s:
    s.polyline("outline", [(-25, -5), (5, -5), (5, 15), (-5, 15), (-5, 5), (-25, 5)], closed=True)

model.extrude("bracket", "outline", distance=1.5, op="new", body="bracket")

model.fillet("corner_rounds", "select(edges, '|Z')", 0.5)

model.cylinder("hole1", radius=1.5, height=3.5, at=(0, 0, -1), direction=(0, 0, 1), op="cut")
model.cylinder("hole2", radius=1.5, height=3.5, at=(-10, 0, -1), direction=(0, 0, 1), op="cut")
model.cylinder("hole3", radius=1.5, height=3.5, at=(-20, 0, -1), direction=(0, 0, 1), op="cut")
model.cylinder("hole4", radius=1.5, height=3.5, at=(0, 10, -1), direction=(0, 0, 1), op="cut")

result = model.result()
