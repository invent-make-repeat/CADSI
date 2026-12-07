from steve import Model
import math
model = Model()
with model.sketch('hex', on='XY') as s:
    s.polygon('p', center=(0, 0), radius=5.5 / 2, sides=6, inscribed=False, rotation=30)
model.extrude('body', 'hex', distance=12, op='join')
model.cylinder('stud', radius=3/2, height=6, at=(0, 0, 0), direction=(0, 0, -1), op='join')
model.chamfer('cham', 'edge(stud.top|stud.side)', 0.5, angle=45)
model.hole('drill', on='body.end', points=[(0, 0)], diameter=3, depth=7)
model.cone('point', radius1=1.5, radius2=0, height=1.5, at=(0, 0, 5), direction=(0, 0, -1), op='cut')
result = model.result()
