---
id: comp-plate
type: component
title: Plate body
parent: docs-sample-plate
anchors: [body:plate]
data: [plate-specs]
summary:
  - {label: Material, ref: data.plate-specs.material}
  - {label: Length, ref: plate.length}
  - {label: Width, ref: plate.width}
  - {label: Thickness, ref: plate.height}
directives:
  Purpose: One sentence on what the plate body is made of and what it carries.
  Geometry: Describe the block size and the rounded vertical corners, citing the sizes.
pin: {revision: afef1684f074, geometry_hash: gf651be20275ef6d2}
---
## Purpose
<!-- steve-docs:generated section="Purpose" inputs="38dc0562a02b303d" writer="fake-1" -->
This purpose section describes the Plate body component. Key values: coarse {{data.plate-specs.clearance.coarse}}, fine {{data.plate-specs.clearance.fine}}, max {{data.plate-specs.clearance.max}}, medium {{data.plate-specs.clearance.medium}}. Related: [[feat-holes]], [[feat-round-corners]].

_Drafted by the offline fake writer from directive mkaeja._
<!-- /steve-docs:generated -->

## Geometry
<!-- steve-docs:generated section="Geometry" inputs="8c761f3802a0eb7a" writer="fake-1" -->
This geometry section describes the Plate body component. Key values: coarse {{data.plate-specs.clearance.coarse}}, fine {{data.plate-specs.clearance.fine}}, max {{data.plate-specs.clearance.max}}, medium {{data.plate-specs.clearance.medium}}.

_Drafted by the offline fake writer from directive adogmn._
<!-- /steve-docs:generated -->
```steve-embed
type: feature-table
features: [plate, round_corners]
caption: Body features
```

## Requirements
::: human id="HS-plate-2" author="Darrin"
Material is 6061-T6 aluminium, machined from plate stock.
:::
