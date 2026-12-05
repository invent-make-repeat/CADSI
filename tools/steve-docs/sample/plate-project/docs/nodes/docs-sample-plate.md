---
id: docs-sample-plate
type: design
title: Docs sample plate
summary:
  - {label: Revision, ref: rev.id}
  - {label: Size, ref: geom.size.x}
  - {label: Width, ref: geom.size.y}
  - {label: Thickness, ref: plate.height}
  - {label: Volume, ref: geom.volume, format: round0}
directives:
  Overview: Say in two sentences what this plate is and that it mounts with four screws. Mention the overall size.
pin: {revision: afef1684f074, geometry_hash: g154816a263a66551}
---
## Overview
<!-- steve-docs:generated section="Overview" inputs="bdc77494a6cfcf3a" writer="fake-1" -->
This overview section describes the Docs sample plate design. Key values: area {{geom.area}}, size x {{geom.size.x}}, size y {{geom.size.y}}, size z {{geom.size.z}}. Related: [[comp-plate]].

_Drafted by the offline fake writer from directive fjclko._
<!-- /steve-docs:generated -->

## Requirements
::: human id="HS-plate-1" author="CAD SI" check="four_holes"
The plate mounts with four M5 socket head screws, one near each corner.
:::

## Model
```steve-embed
type: model-view
view: top
caption: Model at the current revision
```
