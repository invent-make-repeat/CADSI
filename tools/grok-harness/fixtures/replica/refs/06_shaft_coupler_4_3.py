from steve import Model
model = Model()
model.cylinder("cylinder", radius=3, height=10, at=(0, 0, 0), direction=(0, 0, 1))
model.cylinder("bore", radius=2, height=5, at=(0, 0, 0), direction=(0, 0, 1), op="cut")
model.hole("top_bore", on="cylinder.top", points=[(0,0)], diameter=3, depth=5)
model.cylinder("upper_set_screw", radius=1.5, height=4.0716, at=(-4, 0, 7.8976), direction=(1, 0, 0), op="cut")
model.cylinder("lower_set_screw", radius=1.5, height=5.0716, at=(-4, 0, 1.8976), direction=(1, 0, 0), op="cut")
result = model.result()