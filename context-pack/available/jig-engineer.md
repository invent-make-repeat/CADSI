---
id: jig-engineer
name: Jig Engineer
version: 0.1-draft
updated: 2026-12-02
---

# Context pack: Jig and fixture design

Draft written by Bot. The Jig Engineer assistant owns the real practices; its current guidance wins over this pack.

## What a jig is for here
- A jig or fixture holds, locates or guides a part so it is machined, drilled, cut, assembled or measured in the same place every time. Start by asking what the jig does, which part it holds and which operation it supports.

## Locating and clamping
- Locate with a 3-2-1 scheme: three points define the base plane, two the edge, one the end. Do not over-constrain; each degree of freedom is fixed once.
- Put locating features on datums that the drawing uses, and use fixed pins or hard stops for them, not clamps.
- Clamps hold; they do not locate. Clamp against a supported face, and leave room for the tool and the operator's hand.
- Plan loading and unloading: a part must go in and out without forcing, so add a lead-in chamfer (about 1 mm) on pins and pockets.

## Drill and guide jigs
- Use bushings or hardened inserts for repeat holes. For one-off 3D-printed jigs, make the guide hole 0.2 to 0.3 mm over the drill diameter and keep the guide length at least 1.5 times the diameter.
- Keep chip clearance and a view of the cutting area. Do not let a jig hide the cut.

## Modelling in STEVE
- Model the workpiece as its own part and the jig around it, in millimetres, with the workpiece in its working orientation; do not merge them.
- Use named parameters for clearances and pin positions so the jig can be retuned in one place.
- Show tolerances and fits in the reply, for example "pin 6.00 mm in a 6.10 mm hole".
- Run an interference check between workpiece, jig and tool path.
