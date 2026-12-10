from steve import Model
model = Model()
with model.sketch("chassis_sk", on="XY") as s:
    s.polyline("chassis_outline", [(30, -190), (30, -107), (40, -107), (40, -85), (30, -85), (30, 0), (-30, 0), (-30, -85), (-40, -85), (-40, -107), (-30, -107), (-30, -190)])
model.extrude("chassis_plate", "chassis_sk", distance=10, op="new", body="chassis")
for i, (x, y) in enumerate([(0, -157), (0, -122), (15, -80), (-15, -80)]):
    model.cylinder(f"vhole_{i}", radius=1.25, height=12, at=(x, y, -1), direction=(0, 0, 1), op="cut", body="chassis")
for i, y in enumerate([-127, -170, -32.5]):
    model.cylinder(f"sidehole_{i}", radius=2.5, height=11, at=(31, y, 5), direction=(-1, 0, 0), op="cut", body="chassis")
    model.cylinder(f"sidehole_{i + 3}", radius=2.5, height=11, at=(-31, y, 5), direction=(1, 0, 0), op="cut", body="chassis")
model.cylinder("axle_0", radius=1.25, height=11, at=(31, -80, 5), direction=(-1, 0, 0), op="cut", body="chassis")
model.cylinder("axle_1", radius=1.25, height=11, at=(-31, -80, 5), direction=(1, 0, 0), op="cut", body="chassis")
model.cylinder("rear_0", radius=1.25, height=11, at=(-15, 1, 5), direction=(0, -1, 0), op="cut", body="chassis")
model.cylinder("rear_1", radius=1.25, height=11, at=(15, 1, 5), direction=(0, -1, 0), op="cut", body="chassis")
result = model.result()