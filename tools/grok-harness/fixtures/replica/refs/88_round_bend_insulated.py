from steve import Model
model = Model()
with model.sketch("duct_sk", on="YZ") as s:
    s.circle("duct_outer", (0, 0), 75)
model.revolve("duct", "duct_sk", axis=((0, -150, 0), (0, 0, 1)), angle=-90, op="new", body="duct")
with model.sketch("duct_bore_sk", on="YZ") as s:
    s.circle("duct_inner", (0, 0), 72)
model.revolve("duct_bore", "duct_bore_sk", axis=((0, -150, 0), (0, 0, 1)), angle=-90, op="cut", body="duct")
with model.sketch("jacket_sk", on="YZ") as s:
    s.circle("jacket_outer", (0, 0), 100.4)
model.revolve("jacket", "jacket_sk", axis=((0, -150, 0), (0, 0, 1)), angle=-90, op="new", body="jacket")
with model.sketch("jacket_bore_sk", on="YZ") as s:
    s.circle("jacket_inner", (0, 0), 75)
model.revolve("jacket_bore", "jacket_bore_sk", axis=((0, -150, 0), (0, 0, 1)), angle=-90, op="cut", body="jacket")
model.cylinder("flange_a", radius=90, height=3, at=(0, 0, 0), direction=(1, 0, 0), op="new", body="flange_a")
model.cylinder("flange_a_bore", radius=75, height=5, at=(-1, 0, 0), direction=(1, 0, 0), op="cut", body="flange_a")
model.cylinder("flange_b", radius=90, height=3, at=(150, -150, 0), direction=(0, 1, 0), op="new", body="flange_b")
model.cylinder("flange_b_bore", radius=75, height=5, at=(150, -151, 0), direction=(0, 1, 0), op="cut", body="flange_b")
result = model.result()