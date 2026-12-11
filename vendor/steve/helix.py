"""Helices, 3D construction curves and ISO metric threads: the geometry behind Model.helix, Model.curve and
Model.thread (steve/model.py). Pure geometry: no model state, so each piece is testable on its own."""
from __future__ import annotations

import math
import re

import cadquery as cq

# ISO 261 / ISO 262 coarse pitches (mm) by nominal diameter. Fine pitches are given as "M8x1" or pitch=.
COARSE_PITCH = {
    1.0: 0.25, 1.2: 0.25, 1.4: 0.3, 1.6: 0.35, 1.8: 0.35, 2.0: 0.4, 2.2: 0.45, 2.5: 0.45, 3.0: 0.5, 3.5: 0.6, 4.0: 0.7,
    4.5: 0.75, 5.0: 0.8, 6.0: 1.0, 7.0: 1.0, 8.0: 1.25, 10.0: 1.5, 12.0: 1.75, 14.0: 2.0, 16.0: 2.0, 18.0: 2.5,
    20.0: 2.5, 22.0: 2.5, 24.0: 3.0, 27.0: 3.0, 30.0: 3.5, 33.0: 3.5, 36.0: 4.0, 39.0: 4.0, 42.0: 4.5, 45.0: 4.5,
    48.0: 5.0, 52.0: 5.0, 56.0: 5.5, 60.0: 5.5, 64.0: 6.0,
}
SIZE = re.compile(r"\s*[Mm]\s*(\d+(?:\.\d+)?)\s*(?:[xX\u00d7]\s*(\d+(?:\.\d+)?))?\s*")
# ISO 68-1 basic profile: H = P·√3/2; the thread depth from the major to the minor diameter is 5H/8.
DEPTH = 5 / 8 * math.sqrt(3) / 2  # × P
OVERLAP = {"internal": 0.125, "external": 0.08}  # × P: how far the cutting tool reaches past the wall it cuts into.


class ThreadError(ValueError):
    """A thread size or placement that can't be used; the message is shown on the feature."""


def parse_size(size, pitch=None) -> tuple[float, float, str]:
    """(nominal diameter, pitch, label) for "M5", "M5x0.8" or "M8 x 1"; pitch= wins over a coarse default."""
    if not isinstance(size, str) or not (m := SIZE.fullmatch(size)):
        raise ThreadError(f"Thread size {size!r} must be an ISO metric size like \"M5\" or \"M8x1\".")
    diameter = float(m.group(1))
    given = float(m.group(2)) if m.group(2) else None
    if pitch is not None:
        try:
            pitch = float(pitch)
        except (TypeError, ValueError):
            raise ThreadError("pitch= must be a number of mm, like 0.8.") from None
        if given is not None and abs(given - pitch) > 1e-9:
            raise ThreadError(f"{size} says pitch {given:g} and pitch= says {pitch:g}: give one of them.")
    pitch = pitch if pitch is not None else given if given is not None else COARSE_PITCH.get(diameter)
    if pitch is None:
        raise ThreadError(f"M{diameter:g} has no ISO coarse pitch here: give it, like \"M{diameter:g}x1\".")
    if not 0 < pitch < diameter / 2:
        raise ThreadError(f"Pitch {pitch:g} doesn't suit a {diameter:g} mm thread.")
    label = f"M{diameter:g}" if given is None and pitch == COARSE_PITCH.get(diameter) else f"M{diameter:g}x{pitch:g}"
    return diameter, pitch, label


def minor_diameter(major: float, pitch: float) -> float:
    """ISO basic minor diameter D1 = D − 1.0825·P (an internal thread's crest: the tap drill size)."""
    return major - 2 * DEPTH * pitch


def size_for(diameter: float, internal: bool) -> tuple[float, float, str] | None:
    """The coarse ISO size a cylinder of this diameter takes: a hole at the minor diameter, a shaft at the major."""
    best = None
    for major, pitch in COARSE_PITCH.items():
        fit = minor_diameter(major, pitch) if internal else major
        error = abs(fit - diameter)
        if error <= max(0.04 * diameter, 0.05) and (best is None or error < best[0]):
            best = (error, major, pitch)
    return None if best is None else (best[1], best[2], f"M{best[1]:g}")


def frame(at, direction, x_dir=None, start_angle=0.0) -> cq.Plane:
    """A right-handed frame at `at` whose normal is `direction` and whose x points where a helix starts."""
    origin = cq.Vector(*(float(v) for v in at))
    normal = cq.Vector(*(float(v) for v in direction))
    if normal.Length < 1e-9:
        raise ThreadError("direction= is a zero vector: give (dx, dy, dz).")
    normal = normal.normalized()
    if x_dir is not None:
        x = cq.Vector(*(float(v) for v in x_dir))
        x = x - normal * x.dot(normal)
        if x.Length < 1e-9:
            raise ThreadError("x_dir= runs along the axis: it must point across it, to where the helix starts.")
        plane = cq.Plane(origin=origin, xDir=x.normalized(), normal=normal)
    else:
        plane = cq.Plane(origin=origin, normal=normal)
    if start_angle:
        a = math.radians(float(start_angle))
        x = plane.xDir * math.cos(a) + plane.yDir * math.sin(a)
        plane = cq.Plane(origin=origin, xDir=x, normal=normal)
    return plane


def helix_wire(pitch, height, radius, plane: cq.Plane, lefthand=False, taper=0.0) -> cq.Wire:
    """A helix of `height` along the plane's normal from its origin, starting at radius along its x. `taper` (degrees)
    makes it conical: positive widens as it rises."""
    wire = cq.Wire.makeHelix(float(pitch), float(height), float(radius), angle=float(taper) if taper else 360.0,
                             lefthand=bool(lefthand))
    return wire.moved(cq.Location(plane))


def start_frames(wire: cq.Wire, axis_point=None, axis_dir=None) -> dict[str, cq.Plane]:
    """Planes for profiles at a curve's ends: `start` and `end` are normal to the curve there; for a helix,
    `section` is the plane through its axis at the start (x outward from the axis, y along it), where a thread's
    profile is drawn."""
    out = {}
    for key, t in (("start", 0.0), ("end", 1.0)):
        p, tangent = wire.positionAt(t), wire.tangentAt(t).normalized()
        if axis_point is not None:
            radial = p - axis_point - axis_dir * (p - axis_point).dot(axis_dir)
            radial = radial - tangent * radial.dot(tangent)
            out[key] = cq.Plane(origin=p, xDir=radial.normalized(), normal=tangent)
        else:
            out[key] = cq.Plane(origin=p, normal=tangent)
    if axis_point is not None:
        p = wire.positionAt(0)
        radial = (p - axis_point - axis_dir * (p - axis_point).dot(axis_dir)).normalized()
        out["section"] = cq.Plane(origin=p, xDir=radial, normal=radial.cross(axis_dir))
    return out


def thread_profile(major: float, pitch: float, internal: bool, depth=None, root=None) -> list[tuple[float, float]]:
    """The cutting tool's section as (radius, axial offset) points, closed: the ISO 68-1 flat-root basic profile.
    Internal: the groove cut outward from the minor diameter (crest) to the major (root flat P/8). External: the
    groove cut inward from the major diameter (crest) to the minor (root flat P/4). The tool reaches a little past the
    wall it cuts (OVERLAP) so the cut is clean; the flanks are 60° apart."""
    half = math.tan(math.radians(30))
    depth = DEPTH * pitch if depth is None else depth  # Overrides (depth, root flat width) for non-ISO threads.
    r_major, r_minor = major / 2, major / 2 - depth
    if internal:
        reach = r_minor - OVERLAP["internal"] * pitch
        w_root = pitch / 16 if root is None else root / 2  # half of P/8
        w_reach = w_root + (r_major - reach) * half
        return [(reach, -w_reach), (r_major, -w_root), (r_major, w_root), (reach, w_reach)]
    reach = r_major + OVERLAP["external"] * pitch
    w_root = pitch / 8 if root is None else root / 2  # half of P/4
    w_reach = w_root + (reach - r_minor) * half
    return [(reach, w_reach), (r_minor, w_root), (r_minor, -w_root), (reach, -w_reach)]


def profile_wire(points, section: cq.Plane, axis_point: cq.Vector, axis_dir: cq.Vector) -> cq.Wire:
    """The (radius, axial offset) points as a closed wire in the axial `section` plane."""
    radial = section.xDir
    start = section.origin
    base = axis_point + axis_dir * (start - axis_point).dot(axis_dir)  # The axis point level with the start.
    pts = [base + radial * r + axis_dir * z for r, z in points]
    return cq.Wire.makePolygon(pts, close=True)


def sample(wire: cq.Wire, count: int = 0) -> list[list[float]]:
    """Points along a curve for showing it: about one per 2 mm, 16 to 400."""
    n = count or max(16, min(400, int(wire.Length() / 2) + 1))
    return [[round(v, 5) for v in wire.positionAt(i / n).toTuple()] for i in range(n + 1)]


def groove_tools(major, pitch, length, plane: cq.Plane, internal: bool, lefthand=False, pieces=1, overlap=0.02, depth=None, root=None):
    """The thread's cutting tool(s): the ISO section swept along a helix at the major radius (Frenet), in `pieces`
    lengths along the axis that overlap by `overlap` × pitch (one boolean with a long helical sweep sometimes misses
    its intersections with cones and other curved faces; shorter pieces don't). Each item: (solid, {key: [faces]})
    with keys "start" (first piece), "end" (last piece), "flank_a", "root", "flank_b"."""
    from OCP.BRepOffsetAPI import BRepOffsetAPI_MakePipeShell
    out = []
    hand = -1 if lefthand else 1
    for i in range(pieces):
        a = i * length / pieces
        b = min(length, (i + 1) * length / pieces + (overlap * pitch if i < pieces - 1 else 0.0))
        turn = math.radians(360.0 * a / pitch) * hand
        x = plane.xDir * math.cos(turn) + plane.yDir * math.sin(turn)
        local = cq.Plane(origin=plane.origin + plane.zDir * a, xDir=x, normal=plane.zDir)
        path = helix_wire(pitch, b - a, major / 2, local, lefthand)
        frames = start_frames(path, local.origin, local.zDir)
        section = profile_wire(thread_profile(major, pitch, internal, depth, root), frames["section"], local.origin, local.zDir)
        maker = BRepOffsetAPI_MakePipeShell(path.wrapped)
        maker.SetMode(True)  # Frenet: exact along a helix, so the section stays in the plane through the axis.
        maker.Add(section.wrapped, False, False)
        maker.Build()
        if not maker.IsDone() or not maker.MakeSolid():
            raise ThreadError("The thread's groove could not be swept; check its size, pitch and length.")
        faces = {}
        if i == 0:
            faces["start"] = [maker.FirstShape()]
        if i == pieces - 1:
            faces["end"] = [maker.LastShape()]
        # The section's edges in order: reach → root (flank a), the root, root → reach (flank b), the reach.
        for key, edge in zip(("flank_a", "root", "flank_b"), section.Edges()):
            faces[key] = [s for s in maker.Generated(edge.wrapped) if s.ShapeType().name == "TopAbs_FACE"]
        out.append((cq.Shape.cast(maker.Shape()), faces))
    return out


def groove_probes(major, pitch, length, plane: cq.Plane, internal: bool, lefthand=False, depth=None):
    """Points to check a thread's cut by: (inside the groove, between grooves) pairs along the helix, both midway
    through the thread's depth. After the cut, a groove point in the body's material means the boolean missed it,
    and a point between grooves that was material and is gone means it cut too much."""
    depth = DEPTH * pitch if depth is None else depth
    r_mid = major / 2 - depth / 2
    hand = -1 if lefthand else 1
    count = max(12, min(400, int(12 * length / pitch)))
    probes = []
    for j in range(count):
        z = (j + 0.5) * length / count
        turn = math.radians(360.0 * z / pitch) * hand
        radial = plane.xDir * math.cos(turn) + plane.yDir * math.sin(turn)
        groove = plane.origin + plane.zDir * z + radial * r_mid
        between = groove + plane.zDir * (pitch / 2) if z + pitch / 2 < length else groove - plane.zDir * (pitch / 2)
        probes.append((groove, between))
    return probes


def inside(solid: cq.Shape, point: cq.Vector, tolerance=1e-6) -> bool:
    from OCP.BRepClass3d import BRepClass3d_SolidClassifier
    from OCP.TopAbs import TopAbs_IN
    from OCP.gp import gp_Pnt
    classifier = BRepClass3d_SolidClassifier(solid.wrapped, gp_Pnt(point.x, point.y, point.z), tolerance)
    return classifier.State() == TopAbs_IN
