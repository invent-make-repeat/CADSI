---
id: next-gen-pod
name: Next Gen Pod
version: 0.1-draft
updated: 2026-12-02
---

# Context pack: Next Gen Pod (CAD conventions)

Draft written by Bot from the Next Gen Pod project's design notes. The Next Gen Pod assistant owns the real rules; if this pack and its current rules disagree, its rules win, so say so.

## What the project is
- A modular office pod made of a structural ring, wall and ceiling panels, EPP (foamed polypropylene) fill, and sheet-metal brackets. It comes in seven sizes called S1 to S7, each with variants, so always ask which size and variant a document is for.
- Rules are numbered design rules ("DR-nnn"). A document can carry a rule number in a part or feature name; keep those names when you edit.

## Modelling conventions
- Ask whether a document is in inches or millimetres before adding dimensions; the pod notes mix inches (spans, panels), millimetres (reveals, sag) and gauge/ksi for steel. State the unit you used in every reply.
- Keep part names stable and descriptive (ring, panel, bracket, tube, fill strip). Many studies refer to parts by name, so renaming breaks them.
- Model each sheet-metal bracket as one bent body with its real thickness and bend radius from the document; do not approximate bends as separate plates.
- Add fixtures, signage or control-panel placeholders as separate parts that can be hidden, and check for interference afterwards: the pod is checked for zero 3D clashes.
- Parts that repeat across sizes should share one parameter set (length, count) so S1 to S7 can be regenerated; never hard-code a size-specific number inside a shared part.

## Checks to run after any edit
- `cad_inspect` for bounds, volume and face counts before and after, and report changes.
- Interference between neighbouring parts, and clearance around fasteners and edges.
- If a change touches lighting, power or structure, say so; those studies are rerun by the Next Gen Pod assistant, not by you.

## Boundaries
- Do not add or quote prices, costs or bill-of-materials values.
- Do not delete or rename a design-rule reference, and do not remove a feature unless asked.
