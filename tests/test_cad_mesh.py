"""Mixed-shape display meshing (steve_desktop.cad_mesh): Delabella on the simple faces of a part that also has freeform
faces, with the seams between the two algorithms checked: every edge shared by two faces gets the same nodes on both,
the welded mesh has no free or non-manifold edges beyond what the fork's own mesh has, and area and volume match it."""
import time
import unittest

try:
    import cadquery as cq
    from cadquery.occ_impl import shapes
    from OCP.BRep import BRep_Tool
    from OCP.BRepTools import BRepTools
    from OCP.TopAbs import TopAbs_REVERSED
    from OCP.TopLoc import TopLoc_Location
    import numpy as np
    from scipy.spatial import cKDTree
    AVAILABLE = hasattr(shapes, '_MESH_ANALYTIC_SURFACES')
except ImportError:
    AVAILABLE = False

if AVAILABLE:
    from steve_desktop import cad_mesh


def plate_with_dimple(count):
    plate = cq.Workplane('XY').box(200, 200, 6).faces('>Z').workplane().rarray(8, 8, count, count).hole(4)
    bowl = cq.Workplane('XZ').spline([(0, -4), (4, -3), (9, -1.5), (14, 0)]).lineTo(14, 2).lineTo(0, 2).close().revolve(360, (0, 0, 0), (0, 1, 0))
    return plate.cut(bowl.translate((4, 4, 3))).val()


def spline_plate():
    points = [(0, 0), (40, -8), (80, 6), (100, 40), (70, 80), (30, 70), (-10, 40)]
    outline = cq.Workplane('XY').spline(points + [points[0]]).close().extrude(6)
    return outline.faces('>Z').workplane().rarray(6, 6, 14, 10).hole(2.5).val()


def lofted_post():
    loft = cq.Workplane('XY').rect(60, 40).workplane(offset=40).circle(15).loft()
    return loft.faces('>Z').workplane().rarray(5, 5, 3, 3).hole(2).faces('<Z').workplane().rarray(8, 8, 5, 4).hole(3).val()


def swept_pin():
    path = cq.Workplane('XZ').spline([(0, 0), (20, 10), (40, 0), (60, 15)])
    return cq.Workplane('XY').circle(4).sweep(path).faces('<Z').workplane().circle(2).cutBlind(-5).val()


def ordinary_part(offset=0):
    return cq.Workplane('XY').box(60, 40, 10).edges('|Z').fillet(3).faces('>Z').workplane().rarray(8, 8, 6, 4).hole(2.5).val().moved(cq.Location(cq.Vector(offset, 0, 0)))


def mixed_assembly():
    parts = [plate_with_dimple(8), lofted_post().moved(cq.Location(cq.Vector(150, 0, 0))), ordinary_part(0).moved(cq.Location(cq.Vector(0, 150, 0))),
             swept_pin().moved(cq.Location(cq.Vector(0, -80, 0))), spline_plate().moved(cq.Location(cq.Vector(-150, 0, 0)))]
    return cq.Compound.makeCompound(parts)


def ordinary_assembly():
    return cq.Compound.makeCompound([ordinary_part().moved(cq.Location(cq.Vector(0, 70 * i, 0))) for i in range(6)])


def face_triangles(shape):
    """Per-face (nodes, triangles) in world coordinates, triangles oriented outward."""
    vertices, triangles, offset = [], [], 0
    for face in shape.Faces():
        location = TopLoc_Location()
        triangulation = BRep_Tool.Triangulation_s(face.wrapped, location)
        if triangulation is None:
            continue
        transform = location.Transformation()
        for i in range(triangulation.NbNodes()):
            point = triangulation.Node(i + 1).Transformed(transform)
            vertices.append([point.X(), point.Y(), point.Z()])
        reverse = face.wrapped.Orientation() == TopAbs_REVERSED
        for i in range(triangulation.NbTriangles()):
            a, b, c = triangulation.Triangle(i + 1).Get()
            triangles.append([offset + a - 1, offset + (c if reverse else b) - 1, offset + (b if reverse else c) - 1])
        offset += triangulation.NbNodes()
    return np.array(vertices), np.array(triangles)


def welded_report(shape, weld=1e-3):
    vertices, triangles = face_triangles(shape)
    root = np.arange(len(vertices))
    def find(a):
        while root[a] != a:
            root[a] = root[root[a]]
            a = root[a]
        return a
    for a, b in cKDTree(vertices).query_pairs(weld, output_type='ndarray'):
        ra, rb = find(a), find(b)
        if ra != rb:
            root[max(ra, rb)] = min(ra, rb)
    welded = np.array([find(i) for i in range(len(vertices))])[triangles]
    welded = welded[(welded[:, 0] != welded[:, 1]) & (welded[:, 1] != welded[:, 2]) & (welded[:, 0] != welded[:, 2])]
    edges = np.sort(np.concatenate([welded[:, [0, 1]], welded[:, [1, 2]], welded[:, [2, 0]]]), axis=1)
    _, counts = np.unique(edges, axis=0, return_counts=True)
    a, b, c = vertices[triangles[:, 0]], vertices[triangles[:, 1]], vertices[triangles[:, 2]]
    return {'triangles': len(triangles), 'free': int((counts == 1).sum()), 'non_manifold': int((counts > 2).sum()),
            'volume': float(np.einsum('ij,ij->i', a, np.cross(b, c)).sum() / 6), 'area': float(np.linalg.norm(np.cross(b - a, c - a), axis=1).sum() / 2)}


def shared_edge_gap(shape):
    """The largest distance between the two faces' nodes along any edge they share, and the count of edges whose two
    faces have a different number of nodes on it."""
    gap, mismatched, checked = 0.0, 0, 0
    for edge, faces in shape._entitiesFrom('Edge', 'Face').items():
        unique = []
        for face in faces:
            if not any(face.wrapped.IsSame(other.wrapped) for other in unique):
                unique.append(face)
        if len(unique) != 2:
            continue
        sides = []
        for face in unique:
            location = TopLoc_Location()
            triangulation = BRep_Tool.Triangulation_s(face.wrapped, location)
            polygon = BRep_Tool.PolygonOnTriangulation_s(edge.wrapped, triangulation, location) if triangulation is not None else None
            if polygon is None:
                break
            transform = location.Transformation()
            sides.append(np.array([[p.X(), p.Y(), p.Z()] for p in (triangulation.Node(polygon.Node(k)).Transformed(transform) for k in range(1, polygon.NbNodes() + 1))]))
        if len(sides) != 2:
            continue
        checked += 1
        if len(sides[0]) != len(sides[1]):
            mismatched += 1
            continue
        gap = max(gap, min(np.abs(sides[0] - sides[1]).max(), np.abs(sides[0] - sides[1][::-1]).max()))
    return gap, mismatched, checked


@unittest.skipUnless(AVAILABLE, "needs CadQuery's fork (occ_impl.shapes._mesh with Delabella)")
class MixedMeshTests(unittest.TestCase):
    def meshes(self, part, tolerance, relative, angular=0.2):
        BRepTools.Clean_s(part.wrapped)
        shapes._mesh(part.wrapped, tolerance, relative, angular, parallel=True)
        stock = welded_report(part)
        BRepTools.Clean_s(part.wrapped)
        cad_mesh.mesh(part.wrapped, tolerance, relative, angular, parallel=True)
        return stock, welded_report(part)

    def check(self, part, tolerance=0.1, relative=True):
        simple, other = cad_mesh.mixed_faces(part.wrapped)
        stock, mixed = self.meshes(part, tolerance, relative)
        gap, mismatched, checked = shared_edge_gap(part)
        self.assertGreater(checked, 0)
        self.assertEqual(mismatched, 0)  # Both faces of every shared edge have the same nodes on it...
        self.assertLess(gap, 1e-4)  # ...at the same places (well inside the kernel's tolerance).
        self.assertEqual((mixed['free'], mixed['non_manifold']), (stock['free'], stock['non_manifold']))  # Welded: as closed as the fork's own mesh.
        self.assertAlmostEqual(mixed['area'], stock['area'], delta=stock['area'] * 1e-3)
        self.assertAlmostEqual(mixed['volume'], stock['volume'], delta=abs(stock['volume']) * 1e-3)
        for face in part.Faces():  # Every face has triangles.
            self.assertIsNotNone(BRep_Tool.Triangulation_s(face.wrapped, TopLoc_Location()))
        return simple, other, stock, mixed

    def test_plate_with_many_holes_and_a_freeform_dimple(self):
        part = plate_with_dimple(14)
        simple, other, stock, mixed = self.check(part)
        self.assertEqual(len(other), 1)
        self.assertGreater(len(simple), 190)
        self.assertEqual(mixed['free'], 0)
        self.assertEqual(mixed['non_manifold'], 0)

    def test_mixed_parts_and_assembly_stay_sealed_at_several_tolerances(self):
        for build in (spline_plate, lofted_post, swept_pin, mixed_assembly):
            part = build()
            for tolerance, relative in ((0.1, True), (0.01, True), (0.05, False), (0.5, False)):
                with self.subTest(part=build.__name__, tolerance=tolerance, relative=relative):
                    simple, other, stock, mixed = self.check(part, tolerance, relative)
                    self.assertTrue(simple and other)
                    self.assertEqual(mixed['free'], 0)

    def test_one_kind_of_face_is_meshed_exactly_as_the_fork_does(self):
        for part in (ordinary_part(), ordinary_assembly()):
            BRepTools.Clean_s(part.wrapped)
            shapes._mesh(part.wrapped, 0.1, True, 0.2, parallel=True)
            stock = face_triangles(part)
            BRepTools.Clean_s(part.wrapped)
            cad_mesh.mesh(part.wrapped, 0.1, True, 0.2, parallel=True)
            mixed = face_triangles(part)
            self.assertTrue(np.array_equal(stock[0], mixed[0]) and np.array_equal(stock[1], mixed[1]))

    def test_same_triangles_every_time(self):
        part = plate_with_dimple(8)
        runs = []
        for _ in range(2):
            BRepTools.Clean_s(part.wrapped)
            cad_mesh.mesh(part.wrapped, 0.1, True, 0.2, parallel=False)
            runs.append(face_triangles(part))
        self.assertTrue(np.array_equal(runs[0][0], runs[1][0]) and np.array_equal(runs[0][1], runs[1][1]))

    def test_a_finer_request_refines_an_existing_mesh(self):
        part = plate_with_dimple(8)
        cad_mesh.mesh(part.wrapped, 0.5, False, 0.5, parallel=True)
        coarse = welded_report(part)['triangles']
        cad_mesh.mesh(part.wrapped, 0.02, False, 0.1, parallel=True)
        fine = welded_report(part)
        self.assertGreater(fine['triangles'], coarse)
        self.assertEqual(fine['free'], 0)

    def test_faster_than_the_default_algorithm_on_the_many_hole_plate(self):
        part = plate_with_dimple(22)
        BRepTools.Clean_s(part.wrapped)
        started = time.perf_counter()
        shapes._mesh(part.wrapped, 0.1, True, 0.2, parallel=True)
        stock = time.perf_counter() - started
        BRepTools.Clean_s(part.wrapped)
        started = time.perf_counter()
        cad_mesh.mesh(part.wrapped, 0.1, True, 0.2, parallel=True)
        mixed = time.perf_counter() - started
        self.assertLess(mixed, stock / 3, (stock, mixed))


if __name__ == '__main__':
    unittest.main()
