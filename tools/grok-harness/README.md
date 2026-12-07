# Grok harness (developer tools, not part of the app)

These scripts exercise the Grok provider against real CAD builds. They score the **built
geometry**, never the model's words, and each run works on a throwaway copy of the CAD folder,
so your own documents are never touched.

## Regression registry

`cases/` holds one YAML file per test case: id, title, prompt, starting fixture, machine-checkable
checks, origin (`suite` or `manual, 2026-12-02`), tags, and an optional `flaky` note.
`results/history.jsonl` is the append-only history of every attempt. Each line has the date and
time in America/Detroit, the app update number, the git commit, the model and provider, and
pass or fail for the case and for each check. Backfilled lines from earlier raw output are marked
`"backfilled": true`.

**Active regression (since 2026-12-07) is the `replica_*` cases only**, plus the offline `/docs` checks
(`docs_*`, runner `steve-docs`, no model). Every other Grok case (plate edits, feature vocabulary, tutorial
`tut_*`, STEP-edit `step_*`, the reply-style case) moved to `cases/archived/`; see "Archived cases" below.

YAML is used for cases (they are edited by hand). JSONL is used for results (they are only ever
appended). Starting parts live in `fixtures/` (`plate_model` is the Model-API plate, `plate_legacy`
is the same plate in plain CadQuery).

### Add a case (one step)

From this folder:

    python new_case.py --id edit_slot --title "Add a slot" \
        --prompt "Cut a 20 mm slot through the plate, centered." \
        --fixture plate_legacy --origin "manual, 2026-12-02" --tag edit

That writes `cases/edit_slot.yaml`. Tighten the `checks` in the file if you want more than the
default "one solid" check, then run it (below). Ids are lowercase letters, digits and underscores.

### Run cases

Live runs need a Mac with **Sign in with xAI** already done in CADSI. Quit CADSI first: the
harness reads the access token from the app's encrypted vault and a refresh would rotate it.
The runner never prints the token. Results contain no tokens, no source, and no model claims.

    python run.py --all --times 3 --provider xai --app-update 18 --commit HEAD
    python run.py --tag edit --times 5 --app-update 18
    python run.py --id edit_cbore_screws,edit_csk_legacy --times 10 --batch cbore-recheck --app-update 18

`--times` is how many times each chosen case is run. `--tag` and `--id` can be combined. Each
attempt is appended to `results/history.jsonl`. Use `--dry-run` to print the command without
calling the model.

### /docs cases (offline, no model)

Cases with `runner: steve-docs` (`docs_build`, `docs_redaction`,
`docs_export_roundtrip`, `docs_stale_revision`) check the /docs prototype in
`tools/steve-docs`. They run through `tools/steve-docs/regress.py` and never
call a model, so they are safe on the box:

    python run.py --tag docs --docs-python /workspace/steve-docs/venv/bin/python --batch docs-r1
    python run.py --id docs_build,docs_redaction --docs-python /workspace/steve-docs/venv/bin/python

`--all` will also include them. They do not need a vault or the CAD app. The
docs Python should have the /docs deps and CADSI's `src/` and `vendor/` on
`sys.path` (the box venv already does). See `tools/steve-docs/README.md`.

`suite.py` is still the underlying geometry runner (same Grok geometry cases, plus the /docs cases above). You can also call it directly:

    python suite.py xai list
    python suite.py xai all 1 out.jsonl
    python suite.py xai edit_cbore_screws 10 out.jsonl

and import that file later (see below).

### Read the history

    python summarize.py
    python summarize.py --case edit_cbore_screws

This prints pass rates per case for every batch, in time order, and flags any case whose pass
rate fell against the previous batch that also ran it. `--case` adds the per-check rates (for
example `heads_seated` and `cbore_2mm` on the socket-screw case).

### Import raw harness output

The import script accepts the JSONL that `suite.py` writes today, including the BOT-23
before/after files (`test`, `run`, `provider`, `model`, `ts`, `passed`, and optional `checks`).
It is the path for folding a later Mac run into the history without rerunning it:

    python import_results.py path/to/out.jsonl --batch cbore-after --app-update 18 --commit a335ee3
    python import_results.py path/to/results-dir --batch vocab-r4 --app-update 6 --backfilled

A folder import skips `all.jsonl` and `*-complete.jsonl` when the shorter file is also present,
so a directory like `bot-23/results/` (with `before.jsonl` and `after.jsonl`) should be imported
one file at a time, each with its own `--batch`. Duplicates of the same batch, case, run and
timestamp are skipped. Source code and claims are not copied.

### STEP edit sequences (tag `step-edit`)

`cases/step_<model>_<k>.yaml` each import a public STEP part and then send 4 to 6 plain-English
edit requests **one at a time** in the same conversation (resize a hole, add a hole at a stated spot,
fillet or chamfer named edges, chamfer a hole rim, pocket, boss, mirror, pattern a hole, stretch the
part, shell). After every prompt the part is scored against the part before that prompt: the change
happened (diameter, position, count, new faces, volume change) and unrelated geometry did not move
(other holes, bounding box). Check kinds are listed in `step_edit.CHECK_KINDS`.

The STEP files are third-party, so they live outside this repository, in the corpus folder
(`CADSI_STEP_CORPUS`, default `/workspace/cadsi-step-edit-corpus`, with `models.json` and licence
notes). Cases are skipped when the corpus is missing. The cases are generated and validated offline
(no model, no tokens) with CAD SI's own import path on a throwaway local server:

    python step_edit_build.py --seeds 2 --write

Each step is kept only if its checks pass on the correct edit (applied with CadQuery) and fail on a
no-op and on a deliberately wrong edit. Validation reports go to `<corpus>/validation/`.

    python suite.py xai list                       # shows each sequence and its prompts
    python run.py --tag step-edit --times 1 --dry-run

### Replica cases (tag `replica`)

`cases/replica_*.yaml` rebuild a public STEP part (CC-BY 3.0 parts from FreeCAD-library, mirrored in `fixtures/replica/`
with `fixtures/replica/LICENSES.md`) from plain-English timeline prompts, one feature per prompt, starting from
`fixtures/replica_starter.py`. `studio_runner.py --tag replica` sends each step in a fresh chat on one new document,
then `replica_check.py` compares the result with the STEP: volume and area within 0.01%, bounds within 0.001 mm, the
same face types and counts, one solid, symmetric difference ~0 and a two-way Hausdorff distance <= 0.001 mm (same
placement required). `fixtures/replica/refs/<model>.py` is a source that passed; `python -m unittest test_replica.py`
checks the cases, the licences and the checker offline.
Multi-solid STEPs (a bearing in its housing, a screw in a bracket) pair each built solid with the nearest reference
solid; every pair must pass and the totals must match. Free-form faces (BSPLINE and friends, e.g. exported threads)
are compared by total area instead of count, while analytic face counts stay exact; a case can loosen `rel_tol`,
`hausdorff` or `freeform_area_tol` on its `replica` check for approximated surfaces. `timeline_sent` keeps the prompts first sent live, corrections included.

### Archived cases

The registry, the suite, and `studio_runner.py` load only YAML files in the top-level `cases/` folder, so nothing in a
subfolder runs. Two archive folders, both kept rather than deleted:

- `cases/archived-failed/`: tutorial and STEP-edit cases that never passed a recorded live run (see the README there).
- `cases/archived/`: every other Grok case retired on 2026-12-07 so that active regression is the replica cases only
  (plate edits, feature vocabulary, the remaining `tut_*` and `step_fc_*` cases, `edit_reply_brief`). `test_registry.py`
  still loads and validates them. To bring one back, `git mv` it to `cases/`; `suite.py` keeps their rules.

### Tests (box-safe)


The registry and summary tests do not need CADSI, a vault, or a model:

    python -m unittest test_registry.py

### Live runs on cadsi.studio (`studio_runner.py`)

Runs the same cases against Grok on cadsi.studio with a test-only agent token (`CADSI_TEST_BOT_TOKEN`, never printed).
The token needs "Allow Grok test runs" on the cadsi.studio agent tokens page, and the server needs its xAI key.

    python studio_runner.py --id box,edit_cbore_screws --times 3 --batch studio-r1
    python studio_runner.py --tag tutorial --times 1
    python studio_runner.py --tag step-edit --times 1   # only if any step-edit cases remain in cases/

Each attempt makes its own `zz-harness-` document, sets it Internal (only its own), and moves it to Trash afterwards
(STEP files it uploaded under `zz-harness/` are deleted). Plate and tutorial cases score from the geometry summary;
STEP edit cases read the source back and rebuild locally against the corpus file. Never touches cost or empties Trash.

## Other scripts

- `trace_xai.py`: a one-shot, request-by-request trace of the xAI chat path.
- `build_try.py`, `dbg_geo.py`: build code snippets directly (no model) and print a geometry summary.
