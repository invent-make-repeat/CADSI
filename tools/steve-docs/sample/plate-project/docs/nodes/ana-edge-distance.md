---
id: ana-edge-distance
type: analysis
title: Hole edge distance
parent: feat-holes
anchors: [feature:holes, feature:plate]
data: [plate-specs]
summary:
  - {label: Result, ref: calc.edge_distance_ratio}
  - {label: Edge distance, ref: calc.min_edge_distance, format: round2}
directives:
  Question: Ask whether there is enough material between each hole and the nearest plate edge.
  Method: Explain that edge distance is measured from the hole edge to the nearest plate edge and compared with the hole diameter.
  Results: Report the minimum edge distance and the ratio to the diameter.
pin: {revision: afef1684f074, geometry_hash: gcc208cdc76129f66}
---
## Question
<!-- steve-docs:generated section="Question" inputs="a2d32579f287d297" writer="fake-1" -->
This question section describes the Hole edge distance analysis. Key values: edge distance ratio {{calc.edge_distance_ratio}}, min edge distance {{calc.min_edge_distance}}, count {{holes.measured.count}}, diameter {{holes.measured.diameter}}.

_Drafted by the offline fake writer from directive ohkodf._
<!-- /steve-docs:generated -->

## Method
<!-- steve-docs:generated section="Method" inputs="de6cd417632b36d9" writer="fake-1" -->
This method section describes the Hole edge distance analysis. Key values: edge distance ratio {{calc.edge_distance_ratio}}, min edge distance {{calc.min_edge_distance}}, count {{holes.measured.count}}, diameter {{holes.measured.diameter}}.

_Drafted by the offline fake writer from directive iojcoj._
<!-- /steve-docs:generated -->

## Results
<!-- steve-docs:generated section="Results" inputs="d148c269b2e0cbc0" writer="fake-1" -->
This results section describes the Hole edge distance analysis. Key values: edge distance ratio {{calc.edge_distance_ratio}}, min edge distance {{calc.min_edge_distance}}, count {{holes.measured.count}}, diameter {{holes.measured.diameter}}.

_Drafted by the offline fake writer from directive cedemh._
<!-- /steve-docs:generated -->

## Conclusions
::: human id="HS-ana-1" author="CAD SI" check="edge_distance_ok"
Edge distance is at least one hole diameter at every hole.
:::
