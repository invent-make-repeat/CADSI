from steve import Model
model = Model()
model.cylinder("disc", radius=8, height=1.8, at=(0, 0, 0), direction=(0, 0, 1))
model.hole("center_hole", on="disc.bottom", points=[(0,0)], diameter=8.4)
result = model.result()
