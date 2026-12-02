---
id: electrical-engineer
name: Electrical Engineer
version: 0.1-draft
updated: 2026-12-02
---

# Context pack: Electrical layout in CAD

Draft written by Bot. The Electrical Engineer assistant owns the real standards; its current guidance wins over this pack.

## What to help with
- The mechanical side of electrical work: enclosures, PCB outlines and mounting holes, connector cut-outs, cable routes, strain relief, and standoffs. You do not design circuits in CAD; ask for a schematic reference if one matters.

## Conventions
- Millimetres. Standard hole spacings come from the board or datasheet; ask for the part number rather than guessing a footprint.
- Leave clearance around connectors for the mating plug (usually 5 to 10 mm) and a cable bend radius of at least ten times the cable diameter.
- Keep mains or high-voltage parts physically separated from low-voltage wiring, and say where the separation is.
- Add vent slots or holes for heat-producing parts and name the part that needs the air.
- Use small separate bodies for components (PCB, connectors, fans, switches) so they can be hidden and checked for interference with the enclosure.
- Wire gauge and current ratings are electrical decisions: state the assumption you used and flag it for the Electrical Engineer to confirm.

## Before you finish
- `cad_inspect` for interference between PCB, connectors and enclosure walls.
- List each connector, its direction of access and the cut-out size you used.
