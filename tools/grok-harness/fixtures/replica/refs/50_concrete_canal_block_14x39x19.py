from steve import Model
model = Model()
model.box("block", 390, 140, 190, at=(0, 0, 0), centered=False, op="new", body="canal")
with model.sketch("channel_sk", on="YZ") as s:
    s.line("c0", (30, 200), (30, 45))
    s.arc("c1", (45, 45), 15, 180, 270)
    s.line("c2", (45, 30), (95, 30))
    s.arc("c3", (95, 45), 15, -90, 0)
    s.line("c4", (110, 45), (110, 200))
    s.line("c5", (110, 200), (30, 200))
model.extrude("channel", "channel_sk", distance=390, op="cut", body="canal")
result = model.result()
