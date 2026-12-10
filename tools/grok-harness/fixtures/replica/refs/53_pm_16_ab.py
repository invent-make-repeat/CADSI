from steve import Model
import math
model = Model()
with model.sketch("flange_sk", on="XY") as s:
    s.line("fl_l1", (6, 0), (20, 0))
    s.line("fl_l2", (20, 0), (20, 4))
    s.line("fl_l3", (20, 4), (6, 4))
    s.arc("fl_a1", (6, 6), 2, 180, 270)
    s.line("fl_l4", (4, 6), (0, 6))
    s.arc("fl_a2", (6, 6), 6, 180, 270)
model.extrude("flange", "flange_sk", distance=42, op="new", body="pm")
with model.sketch("plate_sk", on="YZ") as s:
    s.line("pl_l1", (6, 0), (25.557131851, 9.247626385))
    s.arc("pl_a1", (20, 21), 13, -64.692786660, 64.692786660)
    s.line("pl_l2", (25.557131851, 32.752373615), (6, 42))
    s.line("pl_l3", (6, 42), (6, 0))
model.extrude("plate", "plate_sk", distance=4, op="join", body="pm")
model.plane("hole_plane", on="YZ", offset=-1)
with model.sketch("hole_sk", on="hole_plane") as s:
    s.arc("ph_a1", (20, 21), 8.05, 0, 180)
    s.arc("ph_a2", (20, 21), 8.05, 180, 360)
model.extrude("plate_hole", "hole_sk", distance=6, op="cut", body="pm")
model.plane("fh_plane", on="XZ", offset=-5)
with model.sketch("fh_sk", on="fh_plane") as s:
    s.arc("fh_a1", (14, 5), 2.75, 0, 180)
    s.arc("fh_a2", (14, 5), 2.75, 180, 360)
    s.arc("fh_a3", (14, 37), 2.75, 0, 180)
    s.arc("fh_a4", (14, 37), 2.75, 180, 360)
model.extrude("flange_holes", "fh_sk", distance=6, op="cut", body="pm")
result = model.result()