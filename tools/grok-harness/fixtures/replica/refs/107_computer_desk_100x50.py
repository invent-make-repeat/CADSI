from steve import Model
import math
model = Model()
for name, (x0, x1, y0, y1, z0, h) in {"top": (-500, 500, -236, 264, 499, 15), "side_left": (-500, -485, -200, 250, -251, 750), "side_right": (483, 498, -201, 249, -251, 750), "divider": (-202, -187, -202, 248, -252, 750), "back": (-500, 500, 250, 265, 198, 300), "shelf": (-485, -195, -199, 251, -204, 15), "tray": (-188, 482, -324, 126, 340, 15)}.items():
    model.plane(f"{name}_plane", on="XY", offset=z0)
    with model.sketch(f"{name}_sk", on=f"{name}_plane") as s:
        s.polyline(f"{name}_outline", [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], closed=True)
    model.extrude(name, f"{name}_sk", distance=h, op="new", body=name)
model.cylinder("top_hole", radius=30, height=15, at=(420, 184, 514), direction=(0, 0, -1), op="cut", body="top")
model.cylinder("divider_hole", radius=30, height=15, at=(-187, 168, 418), direction=(-1, 0, 0), op="cut", body="divider")
model.plane("grommet_top_plane", on="XZ", offset=-184)
with model.sketch("grommet_top_sk", on="grommet_top_plane") as s:
    s.polyline("grommet_top_profile", [(445, 494.5), (455, 494.5), (460, 499.5), (450, 499.5), (450, 514.5), (460, 514.5), (455, 519.5), (445, 519.5)], closed=True)
model.revolve("grommet_top", "grommet_top_sk", axis=((420, 184, 0), (0, 0, 1)), angle=360, op="new", body="grommet_top")
model.plane("grommet_side_plane", on="XY", offset=418)
with model.sketch("grommet_side_sk", on="grommet_side_plane") as s:
    s.polyline("grommet_side_profile", [(-205.888800317, 192.7066541124), (-205.888800317, 202.7066541124), (-200.888800317, 207.7066541124), (-200.888800317, 197.7066541124), (-185.888800317, 197.7066541124), (-185.888800317, 207.7066541124), (-180.888800317, 202.7066541124), (-180.888800317, 192.7066541124)], closed=True)
model.revolve("grommet_side", "grommet_side_sk", axis=((0, 167.7066541124, 418), (1, 0, 0)), angle=360, op="new", body="grommet_side")
result = model.result()