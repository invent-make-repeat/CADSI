---
id: athena-spring-plate
name: Athena Spring Plate
version: 0.1-draft
updated: 2026-12-02
---

# Context pack: Athena II resin printing on a spring steel plate

Draft written by Bot. The Athena Spring Plate assistant owns the real settings; its current guidance wins over this pack.

## Setup
- The printer is an Athena II (mSLA, resin). Parts are printed on a flexible spring steel build plate, so a finished part is released by flexing the plate.
- Model in millimetres. A flexible plate means a part may be printed directly on it with both faces flat and no support nubs, as long as the first layers stay fully on the plate.

## Design guidance
- A part meant to sit flat on the plate needs a flat, unbroken bottom face. Add a very small bottom chamfer (about 0.3 mm) if the edge shows an elephant-foot lip.
- Keep large flat areas slightly tilted when the part is not printed directly on the plate, so peel force is spread across the layer.
- Add drain holes (2 mm or more) to hollow parts, and vent holes opposite them.
- Leave 0.1 to 0.2 mm of clearance for fits between resin parts; resin shrinks a little and cleans up tight.
- Keep delicate features away from the plate edge, where flexing is greatest.

## In STEVE
- Name the plate-contact face in the reply and state the orientation you assumed.
- After building, `cad_inspect` that the bottom face is planar, the part is one solid, and its bounds fit the build area.
- Do not invent resin settings (exposure, lift speed). Ask the Athena Spring Plate assistant for them.
