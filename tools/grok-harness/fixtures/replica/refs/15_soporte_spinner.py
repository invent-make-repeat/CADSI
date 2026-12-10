from steve import Model
model = Model()
model.box("base", 30, 30, 20, at=(15, 15, 10), centered=True)
model.fillet("rounds", ["edge(base.x_max|base.y_max)", "edge(base.x_max|base.y_min)", "edge(base.x_min|base.y_max)", "edge(base.x_min|base.y_min)"], 2)
model.fillet("top_round", "base.top", 2)
model.cylinder("boss", radius=11, height=3, at=(15, 15, 20), direction=(0, 0, 1), op="join", body="base")
model.fillet("boss_root", ["edge(boss.side|base.top)"], 1)
model.cylinder("pin", radius=4, height=4, at=(15, 15, 23), direction=(0, 0, 1), op="join", body="base")
result = model.result()