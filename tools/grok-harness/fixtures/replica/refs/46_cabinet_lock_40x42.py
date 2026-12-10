from steve import Model
model = Model()
model.box("body", 8, 40, 42, at=(478, 60, 813), centered=True, op="new", body="lock")
model.fillet("corner_rounds", "select(edges, '|X')", 1)
model.box("tab", 4, 16, 11, at=(477.25, 60, 787.5), centered=True, op="join", body="lock")
model.cylinder("barrel", radius=8.25, height=23, at=(481, 60, 813), direction=(1, 0, 0), op="join", body="lock")
result = model.result()