from steve import Model
model = Model()
with model.sketch("body_sk", on="XY") as s:
    s.rect("body_rect", (0, 0), (102, 147))
model.extrude("body", "body_sk", distance=26.1)
model.cylinder("side_hole_1", radius=1.5, height=104, at=(-1, 31, 6.35), direction=(1, 0, 0), op="cut")
model.cylinder("side_hole_2", radius=1.5, height=104, at=(-1, 72.61, 6.35), direction=(1, 0, 0), op="cut")
model.cylinder("side_hole_3", radius=1.5, height=104, at=(-1, 132.6, 6.35), direction=(1, 0, 0), op="cut")
model.cylinder("bottom_hole_1", radius=1.5, height=6, at=(3.175, 41.28, -1), direction=(0, 0, 1), op="cut")
model.cylinder("bottom_hole_2", radius=1.5, height=6, at=(3.175, 85.73, -1), direction=(0, 0, 1), op="cut")
model.cylinder("bottom_hole_3", radius=1.5, height=6, at=(3.175, 117.48, -1), direction=(0, 0, 1), op="cut")
model.cylinder("bottom_hole_4", radius=1.5, height=6, at=(98.425, 41.28, -1), direction=(0, 0, 1), op="cut")
model.cylinder("bottom_hole_5", radius=1.5, height=6, at=(98.425, 85.73, -1), direction=(0, 0, 1), op="cut")
model.cylinder("bottom_hole_6", radius=1.5, height=6, at=(98.425, 117.48, -1), direction=(0, 0, 1), op="cut")
model.plane("conn_plane", on="XZ", offset=-5)
with model.sketch("pocket_sk", on="conn_plane") as s:
    s.rect("pocket_rect", (11, -1), (48, 4.5))
model.extrude("conn_pocket", "pocket_sk", distance=6, op="cut")
with model.sketch("tongue_sk", on="conn_plane") as s:
    s.polyline("data_tongue", [(13, 2), (33, 2), (33, 1), (34, 1), (34, 3), (13, 3)], closed=True)
    s.polyline("power_tongue", [(36.34, 1), (37.34, 1), (37.34, 2), (46.4, 2), (46.4, 3), (36.34, 3)], closed=True)
model.extrude("conn_tongues", "tongue_sk", distance=5, op="join")
result = model.result()