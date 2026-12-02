---
id: 3d-printing-engineer
name: 3D Printing Engineer
version: 0.1-draft
updated: 2026-12-02
---

# Context pack: 3D printing engineer (design for printing)

Draft written by Bot. The 3D Printing Engineer assistant owns the real guidance; its current advice wins over this pack.

## Printers and processes
- Resin (mSLA) prints are made on an Athena II. FDM prints are made on Bambu printers (an H2D and a P1S). Ask which one a part is for before choosing wall thickness, clearances or supports.
- Model the part exactly as it should be printed, in millimetres, and say which orientation you assumed.

## Design rules of thumb (confirm for the material at hand)
- FDM: walls at least 1.2 mm (three 0.4 mm lines); hole diameters printed about 0.2 mm undersize, so add 0.2 to 0.3 mm of clearance for fits; overhangs steeper than 45 degrees from vertical need support or a redesign.
- Resin: walls at least 1.0 mm; every enclosed cavity needs a drain hole of 2 mm or more; prefer a slight tilt for flat parts so the peel force is spread; round the first-layer edge a little to avoid an elephant-foot lip.
- Flat faces that must be flat on both sides are printed directly on the build plate; do not add support nubs to those faces.
- Do not rely on liquid glue. Join parts with mechanical features: spring pins, snap fits, screws into heat-set inserts, or pin-and-socket joints.

## Supports
- Model supports in CAD as separate bodies, not with slicer auto-supports. For FDM, use breakaway ribs with a small gap or a single-layer contact tip, and keep them as their own named parts so they can be hidden or exported separately.
- Never merge a support body into the part's main solid.

## Before you say a part is printable
- `cad_inspect` the final solid: it must be one watertight solid with the expected volume and bounds.
- List thin walls, tiny features, unsupported overhangs and trapped volumes you found, and what you did about each.
