from steve import Model
model = Model()
model.cylinder("pin", radius=3, height=4, at=(0, 0, 0), direction=(0, 0, 1), op="new", body="pin")
model.cylinder("bore", radius=2, height=6, at=(0, 0, -1), direction=(0, 0, 1), op="cut", body="pin")
model.cylinder("set_screw", radius=1.5, height=3, at=(-4, 0, 1.89758127335), direction=(1, 0, 0), op="cut", body="pin")
result = model.result()