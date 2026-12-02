from steve import Model

# Dimensions are in millimeters.
model = Model()
model.box("plate", 80, 50, 6)
model.fillet("round_corners", "select(edges, '|Z')", 4)
model.hole("holes", on="plate.top", points=[(-30, -15), (30, -15), (-30, 15), (30, 15)], diameter=6)
result = model.result()
