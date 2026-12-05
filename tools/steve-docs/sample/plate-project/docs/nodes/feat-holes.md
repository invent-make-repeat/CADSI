---
id: feat-holes
type: feature
title: Mounting holes
parent: comp-plate
anchors: [feature:holes]
data: [plate-specs]
summary:
  - {label: Diameter, ref: holes.measured.diameter}
  - {label: Count, ref: holes.measured.count}
  - {label: Screw, ref: data.plate-specs.screw}
directives:
  Purpose: Explain that the four holes take the mounting screws, and name the screw.
  Geometry: Give the modeled diameter and the hole count, and say the pattern is symmetric about the plate center.
  Notes: Apply threadlocker (Loctite) before assembly
pin: {revision: afef1684f074, geometry_hash: gbb634b0bb38af80e}
---
## Purpose
<!-- steve-docs:generated section="Purpose" inputs="bba525bf8cc64531" writer="fake-1" -->
This purpose section describes the Mounting holes feature. Key values: count {{holes.measured.count}}, diameter {{holes.measured.diameter}}, coarse {{data.plate-specs.clearance.coarse}}, fine {{data.plate-specs.clearance.fine}}. Related: [[ana-edge-distance]], [[study-hole-size]].

_Drafted by the offline fake writer from directive nnclcc._
<!-- /steve-docs:generated -->

## Geometry
<!-- steve-docs:generated section="Geometry" inputs="b6c33b60627c85e1" writer="fake-1" -->
This geometry section describes the Mounting holes feature. Key values: count {{holes.measured.count}}, diameter {{holes.measured.diameter}}, coarse {{data.plate-specs.clearance.coarse}}, fine {{data.plate-specs.clearance.fine}}.

_Drafted by the offline fake writer from directive igdejf._
<!-- /steve-docs:generated -->
```steve-embed
type: feature-table
features: [holes]
caption: Hole facts (source and measured)
```

## Requirements
::: human id="HS-holes-1" author="CAD SI" check="m5_clearance"
The mounting holes are M5 clearance holes, between 5.3 mm (ISO 273 fine) and 6.6 mm.
:::

::: human id="HS-holes-2" author="CAD SI" check="four_holes"
There are four mounting holes, one near each corner.
:::

## Notes
<!-- steve-docs:generated section="Notes" inputs="72e592c3ad38d2b0" writer="note-1" -->
Apply threadlocker (Loctite) before assembly
<!-- /steve-docs:generated -->
