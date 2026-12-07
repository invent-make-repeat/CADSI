from steve import Model

model = Model()

with model.sketch("hbeam_section", on="XY") as s:
    s.polyline("profile", [
        (-50, 50), (50, 50), (50, 40), (3, 40),
        (3, -40), (50, -40), (50, -50), (-50, -50),
        (-50, -40), (-3, -40), (-3, 40), (-50, 40)
    ], closed=True)

model.extrude("hbeam", "hbeam_section", 50, op="join")
model.fillet("inner_fillet", [
    "edge(hbeam.side(profile.side2)|hbeam.side(profile.side3))",
    "edge(hbeam.side(profile.side3)|hbeam.side(profile.side4))",
    "edge(hbeam.side(profile.side8)|hbeam.side(profile.side9))",
    "edge(hbeam.side(profile.side9)|hbeam.side(profile.side10))"
], 12)

result = model.result()
