---
id: study-hole-size
type: study
title: Hole size study
parent: feat-holes
anchors: [feature:holes]
data: [hole-size-study]
summary:
  - {label: Cases, ref: data.hole-size-study.case_count}
directives:
  Question: Ask which M5 clearance diameter to use, trading screw fit against edge distance.
  Findings: Summarize the trade-off shown in the cases table.
pin: {revision: afef1684f074, geometry_hash: g2a42d55cc8c3e343}
---
## Question
<!-- steve-docs:generated section="Question" inputs="ade9a020f7996f4b" writer="fake-1" -->
This question section describes the Hole size study. Key values: count {{holes.measured.count}}, diameter {{holes.measured.diameter}}, case count {{data.hole-size-study.case_count}}, diameter mm {{data.hole-size-study.cases.0.diameter_mm}}.

_Drafted by the offline fake writer from directive cpobnm._
<!-- /steve-docs:generated -->

## Cases
```steve-embed
type: data-table
dataset: hole-size-study
rows: cases
columns: [case, diameter_mm, edge_mm, e_over_d]
caption: Candidate diameters
```

## Findings
<!-- steve-docs:generated section="Findings" inputs="507023d988f7e3bb" writer="fake-1" -->
This findings section describes the Hole size study. Key values: count {{holes.measured.count}}, diameter {{holes.measured.diameter}}, case count {{data.hole-size-study.case_count}}, diameter mm {{data.hole-size-study.cases.0.diameter_mm}}.

_Drafted by the offline fake writer from directive odckpk._
<!-- /steve-docs:generated -->

## Decision
::: human id="HS-study-1" author="Darrin"
Keep 6 mm: the largest size in the study that keeps edge distance above one hole diameter with room to spare.
:::
