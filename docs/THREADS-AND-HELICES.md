# Helices, 3D paths and threads (source format)

Part sources (main.py) use these Model calls. Each is a feature in the history, shown in the feature tree and edited
in its dialog (Create › Shapes › Helix / Thread; Sweep takes a helix or curve as its path).

## model.helix: a helical path (no body)

    model.helix("coil", pitch=0.9, height=1.6, radius=8.95)          # or turns=, diameter=
    model.helix("spring", pitch=4, turns=6, radius=10, at=(0, 0, 5), direction=(0, 0, 1), lefthand=True, taper=5)

- Winds around the axis through at= along direction=, pitch mm per turn, for height mm (or turns turns).
- Right-handed (counter-clockwise seen from the tip of direction) unless lefthand=True.
- Starts at radius along the axis frame's x (+X for a Z axis, or x_dir=), turned start_angle degrees.
- taper= (degrees, -60 to 60) makes it conical; positive widens as it rises.
- Planes it names, for profile sketches: "coil.start" and "coil.end" (across the curve at its ends, x pointing away
  from the axis) and "coil.section" (through the axis at the start: x outward, y along the axis).

## model.curve: a general 3D path (no body)

    model.curve("route", [(0, 0, 0), (20, 0, 10), (40, 15, 10)])                 # smooth spline through the points
    model.curve("frame", [(0, 0, 0), (10, 0, 0), (10, 10, 5)], kind="polyline")  # straight segments
    model.curve("loop", pts, closed=True, tangents=None)

Names "route.start" and "route.end", planes across the curve at its ends.

## Sweeping along them

    with model.sketch("wire_sk", on="coil.start") as s:
        s.circle("c", (0, 0), 0.45)
    model.sweep("ring", "wire_sk", "coil")

model.sweep(path=) takes a sketch, edge refs, a helix id or a curve id; guide= takes the same. Along a helix the
default orientation is Frenet, which is exact for a helix (the profile turns with the helix about its axis); frenet=,
binormal= and guide= work as before. The side face is "ring.along(coil)"; caps "ring.start" and "ring.end".

## model.thread: ISO metric threads

    model.cylinder("bore", radius=2.067, height=6, at=(0, 0, -5), op="cut")       # M5 tap drill, 4.134 mm
    model.thread("m5", "M5", at=(0, 0, -4.1), length=3.7, internal=True)        # real internal thread
    model.thread("bolt_thread", on="shaft.side")                                 # M8 read from an 8 mm shaft
    model.thread("label_only", "M6", on="hole_1.side", modeled=False)            # cosmetic

- size: "M5" (ISO 261 coarse pitch, M1 to M64) or "M8x1" / pitch= (fine).
- on=: one cylindrical face. It gives the axis, the start, the length (the whole face, or from at=) and whether the
  thread is internal (a hole's wall, drawn at the minor diameter D - 1.0825 P) or external (a shaft at the major
  diameter). With on=, size is optional and is read from the diameter.
- Without on=: at= (the axis point where it starts), direction= (default +Z), length= and internal= are required.
- Profile: ISO 68-1 basic, 60 degree flanks, flat roots (P/8 at an internal thread's root, P/4 at an external one's).
  The groove's centre line spans length from at=.
- modeled=True cuts the helical groove into the body (body=, else the face's body or the active one).
  modeled=False makes no geometry and records the thread for drawings and the build summary.
- Faces: "<id>.root", "<id>.flank_a" (facing the start), "<id>.flank_b", "<id>.start", "<id>.end".
- Detail and summary: size, pitch, internal, modeled, major, minor, length, hand; the summary lists every thread
  under "threads" and every helix and curve under "curves" (with points along it).
- Where one boolean of the long groove misses curved faces (countersink cones at its ends, say), the thread is cut
  again in pieces and checked against sample points; if that still fails the feature reports it instead of leaving
  a wrong solid.

Reference checks (tests/test_helix_thread.py): a split key ring (0.45 mm wire on a 8.95 mm helix, pitch 0.9,
640 degrees) matches its reference to 0.013 % in volume; a 2020 T-nut's M5 thread matches to 0.003 %.
