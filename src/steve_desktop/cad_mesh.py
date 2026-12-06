"""Display meshing for the CAD kernel: Delabella on every simple face, even when the part also has a freeform one.

CadQuery's fork (occ_impl.shapes._mesh) meshes a whole shape with OCCT's Delabella algorithm only when every face is a
plane, cylinder, cone, sphere or torus; one freeform face (a spline, loft, sweep or revolved curve) sends the whole shape
to OCCT's default algorithm, which is much slower on faces with many holes (a plate with 484 holes and one freeform
dimple: 3.7 s against 0.4 s). Here a shape with both kinds is meshed in two passes:

1. Delabella on a compound of the simple faces (the faces' shared edges are discretized there, once);
2. OCCT's default algorithm on the whole shape. Faces that already have a triangulation at the requested precision
   are kept; the edges already discretized are reused, so the freeform faces' triangles meet them node for node.

A shape with only one kind goes straight to the fork's own _mesh, unchanged. Faces collapsed at kernel tolerance (a zero
extent crashes Delabella natively) and faces without geometry stay with the default algorithm, as in the fork.
"""

from __future__ import annotations


def _stock():
    from cadquery.occ_impl import shapes
    return shapes


def mixed_faces(shape, tolerance3d: float | None = None):
    """(simple, other): the shape's geometric faces that Delabella may mesh, and the rest, as TopoDS faces."""
    from OCP.BRep import BRep_Tool
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.Precision import Precision
    from OCP.TopAbs import TopAbs_EDGE, TopAbs_FACE, TopAbs_VERTEX
    from OCP.TopExp import TopExp
    from OCP.TopoDS import TopoDS
    shapes = _stock()
    face_map = shapes.TopTools_IndexedMapOfShape()
    TopExp.MapShapes_s(shape, TopAbs_FACE, face_map)
    cast = getattr(TopoDS, 'Face_s', None) or TopoDS.Face  # cadquery-ocp 8 dropped the _s suffix.
    faces = [cast(face_map.FindKey(i)) for i in range(1, face_map.Extent() + 1)]
    faces = [face for face in faces if BRep_Tool.IsGeometric_s(face)]
    if tolerance3d is None:
        tolerance3d = max(Precision.Confusion_s(), *(BRep_Tool.MaxTolerance_s(shape, kind) for kind in (TopAbs_FACE, TopAbs_EDGE, TopAbs_VERTEX)))
    simple, other = [], []
    for face in faces:
        surface = BRepAdaptor_Surface(face, True)
        analytic = surface.GetType() in shapes._MESH_ANALYTIC_SURFACES
        real = (surface.LastUParameter() - surface.FirstUParameter() > surface.UResolution(tolerance3d)
                and surface.LastVParameter() - surface.FirstVParameter() > surface.VResolution(tolerance3d))
        (simple if analytic and real else other).append(face)
    return simple, other


def mesh(shape, tolerance: float, relative: bool, angular_tolerance: float, parallel: bool = False) -> None:
    """Triangulate shape (a TopoDS_Shape) like the fork's _mesh, but with Delabella on the simple faces of a mixed shape."""
    shapes = _stock()
    try:
        from OCP.BRep import BRep_Tool
        from OCP.BRepMesh import BRepMesh_IncrementalMesh
        from OCP.BRepTools import BRepTools
        from OCP.IMeshTools import IMeshTools_MeshAlgoType_Delabella, IMeshTools_Parameters
        from OCP.TopLoc import TopLoc_Location
        from OCP.BRep import BRep_Builder
        from OCP.TopoDS import TopoDS_Compound
        simple, other = mixed_faces(shape)
    except Exception:  # Nothing here is needed for a correct mesh: the fork's own mesher always is.
        return shapes._mesh(shape, tolerance, relative, angular_tolerance, parallel)
    if not simple or not other:
        return shapes._mesh(shape, tolerance, relative, angular_tolerance, parallel)
    for face in simple + other:
        triangulation = BRep_Tool.Triangulation_s(face, TopLoc_Location())
        if triangulation is not None:
            previous = triangulation.Parameters()
            if previous is None or not previous.HasAngle() or previous.Angle() > angular_tolerance:
                # Stale angular precision: clear it so OCCT refines, as the fork's _mesh does.
                BRepTools.Clean_s(shape)
                break
    compound, builder = TopoDS_Compound(), BRep_Builder()
    builder.MakeCompound(compound)
    for face in simple:
        builder.Add(compound, face)
    delabella = IMeshTools_Parameters()
    delabella.Deflection, delabella.Relative, delabella.Angle, delabella.InParallel = tolerance, relative, angular_tolerance, parallel
    delabella.MeshAlgo = IMeshTools_MeshAlgoType_Delabella
    BRepMesh_IncrementalMesh(compound, delabella)
    default = IMeshTools_Parameters()
    default.Deflection, default.Relative, default.Angle, default.InParallel = tolerance, relative, angular_tolerance, parallel
    BRepMesh_IncrementalMesh(shape, default)
