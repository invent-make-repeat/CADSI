"""Checks for human statements and derived facts for the docs sample plate.

f(key) returns the value of any {{ref}} key for the revision being built.
"""


def _edge_distance(f):
    half_x = f('plate.length') / 2
    half_y = f('plate.width') / 2
    points = f('holes.points')
    d = f('holes.measured.diameter')
    return min(min(half_x - abs(x), half_y - abs(y)) for x, y in points) - d / 2


FACTS = {
    'calc.min_edge_distance': (_edge_distance, 'mm'),
    'calc.edge_distance_ratio': (lambda f: round(f('calc.min_edge_distance') / f('holes.measured.diameter'), 3), None),
}


CHECKS = {
    'four_holes': lambda f: f('holes.measured.count') == 4,
    'm5_clearance': lambda f: f('data.plate-specs.clearance.fine') <= f('holes.measured.diameter') <= f('data.plate-specs.clearance.max'),
    'edge_distance_ok': lambda f: f('calc.edge_distance_ratio') >= f('data.plate-specs.min_edge_ratio'),
}
