from steve import Model
model = Model()
model.cylinder("cylinder", radius=56, height=46, at=(0, 0, 0))
model.fillet("fillets", "select(edges, '%CIRCLE')", 5)
model.cylinder("pocket", radius=45, height=40, at=(0, 0, 6), op="cut")
model.cylinder("recess", radius=50, height=1, at=(0, 0, 0), op="cut")
model.cylinder("hub", radius=12.5, height=1, at=(0, 0, 0), op="join")
model.hole("central_hole", on="cylinder.bottom", points=[(0,0)], diameter=12, kind='counterbore', cbore_diameter=17, cbore_depth=1)
with model.sketch("hex_socket_sketch", on="pocket.bottom") as s:
    s.polygon("hex", center=(0, 0), radius=8.5, sides=6, inscribed=False, rotation=30)
model.extrude("hex_socket", "hex_socket_sketch", distance=-3, op="cut")
result = model.result()