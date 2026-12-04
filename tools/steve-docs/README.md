# CADSI /docs prototype

A documentation tree that lives beside a CADSI project as plain files. This is a
standalone module: it reads CADSI's on-disk format and uses CADSI's unmodified
archive code for export, but it never changes CADSI's own sources.

    <project>/project.steve
    <project>/revisions/<12-hex>/document.json
    <project>/revisions/<12-hex>/geometry.json
    <project>/docs/nodes/<slug>.md      # one Markdown file per node
    <project>/docs/data/<id>.yaml       # numbers and case data, referenced by ID
    <project>/docs/checks.py            # optional statement checks and derived facts

Build-time Python resolves `{{refs}}`, checks human statements, and writes static
HTML. Nothing resolves in the browser.

## Commands

From this folder, with the fork's `src/` and `vendor/` on `PYTHONPATH` (the box
venv at `/workspace/steve-docs/venv` already has a `.pth` for that):

    python -m steve_docs status  sample/plate-project
    python -m steve_docs build   sample/plate-project sample-output/rev1
    python -m steve_docs regen   sample/plate-project          # offline fake writer
    python -m steve_docs pin     sample/plate-project          # after you review a change
    python -m steve_docs export  sample/plate-project plate.zip
    python -m steve_docs export  sample/plate-project public.zip --exclude-redacted
    python -m steve_docs import  plate.zip /tmp/steve-data     # scratch CADSI catalog only

`regen` never calls xAI. It uses a deterministic fake writer. `GrokWriter` is a
stub: pass a `transport` if you wire it up later.

To add a new CADSI revision of the sample (needs CadQuery and CADSI's kernel):

    python make_sample.py /tmp/plate --diameter 8 --message "Holes to 8 mm"
    python demo_new_revision.py /tmp/plate-demo --diameter 8 --out /tmp/plate-demo-site

`demo_new_revision.py` copies the committed sample first, so the tree in git is
untouched.

## Node model

Each node is one Markdown file with YAML front matter. The `id` is a stable,
case-sensitive identifier and must match the file name stem (`DR-190.md` for
`id: DR-190`). The rule is `^[A-Za-z][A-Za-z0-9._-]{1,79}$`, so existing
lowercase ids stay valid, and ids such as `Q-RING-DR038` stay written as they
are. The id must not encode a classification. Types are `design`, `component`,
`feature`, `analysis`, `study` and `record`. Each type has a template under
`steve_docs/templates/` with a short summary layer (the side panel) and a
detail layer (the page sections). A `record` uses sections Decision, Rationale
and Consequences. Optional front matter: `classification` (`public`,
`internal` or `confidential`; if omitted, the existing policy default applies
and unclassified stays closed), `meta` (scalars or lists of scalars, keys
`[a-z][a-z0-9_]{0,40}`), `tags` (short lowercase labels) and `links` (typed
outgoing lists, stored as written). There is no `group` folder type yet.

Body text has to be one of three block kinds, except on a record:

- A generated section, written from a saved directive in front matter. Change
  the directive and run `regen`; do not edit the words.
- A `::: human id="HS-..." author="..." check="..."` statement. Grok may flag it
  as holds, contradicted or unchecked (the optional Python check in
  `docs/checks.py`) but never edits it.
- A ` ```steve-embed ` block (`feature-table`, `data-table`, `model-view`,
  `illumination-view`). Each type always renders a static table or SVG fallback.

A record may also use plain prose in its sections. `human` and `generated`
blocks remain allowed there. Other node types still reject loose text.

Live refs such as `{{holes.measured.diameter}}`, `{{data.plate-specs.screw}}` and
`{{calc.min_edge_distance}}` are resolved from the model and from YAML or JSON
datasets. A broken ref is a hard error that names the file, the line and a
suggestion. Numbers stay in the data files; the Markdown only references them.

Each node pins a CADSI revision and a hash of the geometry its anchors cover.
Status is current, moved (new revision, same geometry), stale, or unpinned.
Markers use a shape plus a text label in blue, orange, yellow or purple. Red and
green are not used.

## Redaction and publishing

Nodes, datasets, individual data fields and embed blocks can be marked
`redacted`. The resolver, embeds and a build-time scan all refuse redacted
values, and the error text does not repeat them. `--exclude-redacted` drops
redacted files from an export and scrubs redacted fields from the rest.

The published site is the current revision only. Every page has the navigation
tree. There are no client-side numbers.

## Export

`export` calls CADSI's unmodified `create_archive` (format `steve.project`,
manifest `steve-project.json`) and appends a `docs/` folder with
`docs/docs-manifest.json`. CADSI's own import accepts the extra entries because
it only reads the files its manifest lists. A docs-aware import restores the
docs tree losslessly. Both paths are tested.

Plain CADSI is unchanged: this package is not on CADSI's import path.

## In the CADSI app

A project whose folder has `docs/` beside `project.steve` shows a **Docs** group at
the end of the left browser (design workspace). It lists the node tree (design,
components, features, analyses, studies, records) with a colourblind-safe status marker
(circle current, diamond moved, triangle stale, octagon with an exclamation mark
contradicted, square unchecked). The word is a hover tooltip and an `aria-label`
on the icon, not drawn beside it. Click a node to rebuild the site and show its
page in a docs view over the 3D model (like the Drawing tab). While the view is
open, CADSI's left browser and right inspector hide so the page can use the
width; **Back to model** (or Esc) restores them. The page's own navigation stays
and works inside the view; its summary column is hidden (`html.embed`). Links
between pages navigate inside the view. **Rebuild** refreshes it, and **Open in
browser** opens the same page in the OS browser (standalone, with nav and
summary). The refresh button on the group rebuilds too. Without `docs/` nothing
is drawn.

The backend is `src/steve_desktop/cad_docs.py`: `GET /v1/documents/<id>/docs`,
`POST .../docs/build`, `GET .../docs/site/<file>` (the built pages, from
`<CADSI data>/cache/docs/<id>/` only, with a no-script CSP) and
`POST .../docs/open` (the OS browser). It calls this package. The frontend store
`useDocs` (`cad-web/src/state/docsTree.ts`) carries each node's summary layer and
the open view for the pop-out panel.

## Tests and registry

    python -m unittest discover -s tests

On the box, use `/workspace/steve-docs/venv/bin/python`. Export and kernel tests
skip if those deps are missing.

Four regression-registry cases live in `tools/grok-harness/cases/`
(`docs_build`, `docs_redaction`, `docs_export_roundtrip`,
`docs_stale_revision`). They run offline through `regress.py` and never call a
model:

    python regress.py --cases docs_build,docs_redaction,docs_export_roundtrip,docs_stale_revision \\
        --times 1 --out /tmp/docs.jsonl --batch docs-r1

    # or, from tools/grok-harness:
    python run.py --tag docs --docs-python /workspace/steve-docs/venv/bin/python --batch docs-r1

`run.py --tag docs` appends the results to the registry history. Use it on a
throwaway `--history` file first if you do not want a docs batch in the shared
log yet.

## Sample

`sample/plate-project` is a real CADSI project: an 80 × 50 × 6 mm plate with
4 mm corner fillets and four 6 mm holes, built with CADSI's
`CadProject`. The committed revision is `afef1684f074`. Rendered HTML from that
revision is in `sample-output/rev1/`.

Cost figures in `docs/data/internal-cost.yaml` are synthetic test values, not
real costing data. Do not add personal details, secrets, or Next Gen Pod cost
data to this tree.

## Adding a note in plain words

`python author_note.py PROJECT NODE "Apply threadlocker (Loctite) before assembly"` saves the words as the node's
`Notes` directive and regenerates that one section through the normal writer path (inputs hash, goes stale like any
prose). The writer is a stand-in that returns the words unchanged; Grok drafting from chat is not wired yet. The
Inspector's Docs section shows the note.

## Classification gate (policy.py)

Every build, share, archive export and Grok read goes through one function, `visible(item, profile, policy)`.
Classes: `public < internal < confidential`; put `classification:` in a node's or dataset's front matter.
An unclassified item gets `default_classification` from `docs/policy.yaml`, which is `confidential` when the file is
absent, so a project nobody has classified shows nothing outside the owner's own box. A misspelled class counts as
confidential. A broken `policy.yaml`, an unknown profile or an unreadable `banned_literals_file` stops the build.

| Profile | Max | Use |
|---|---|---|
| `connector-grok` | internal | what Grok may read; `regen` uses it |
| `access-site` | internal | a private destination |
| `share-coworker` | public | a public destination; the default everywhere (build, status, export, share) |
| `box-only` | confidential | the owner's own machine: in-app Docs view, `pin`, a full backup |

A project's `policy.yaml` may lower a profile's max, never raise it. Cost data is refused in every profile: a dataset
key, node `meta`/`summary` key or tag matching `cost_key_patterns` (regexes on whole words; baseline list built in;
`[]` turns it off) stops the build and the export, naming the key and never a value. Grok may not publish to a public
destination: `publish(..., destination='public'|'private', profile=..., actor='grok')` refuses it.
Command line: `build|status|export --profile NAME`, `steve-share publish --destination public|private --profile NAME`.

### The 3D model's own class

A model (document) has its own class in its `project.steve`, with the same levels and profiles
(`steve_desktop/doc_class.py`). It gates everything the model produces: Grok's CAD tools (read, edit, inspect, export,
revisions, restore, source package, Blender render, and linked models), and the STEP/GLB of a share and the CAD part of an
archive. `publish()` and `export_archive()` check it before writing anything.

| `classification` in project.steve | Meaning |
|---|---|
| absent | made before the gate: **no class chosen**, so **confidential**. Nothing writes this key for such models. |
| `pending` | a new model nobody has classified: **closed** (counts as confidential) until the person chooses |
| `public` / `internal` / `confidential` | the person's choice, made in CADSI's class dialog (or File > Model class…) |
| anything else, or an unreadable project.steve | confidential |

Every model created from now on starts as `pending`. A model from before the gate has no key and is also closed
until the person chooses. There is no silent default: CAD SI opens the class dialog
(blue ○ public, orange ◐ internal, purple ● confidential, each with words) at File > New (and the other new-model
paths), and when opening a model that still has no class, not at first save. If the person chooses a class, it is held in the session so Grok's CAD tools can use the
model at that class immediately, and is written into `project.steve` on first save. If they dismiss the prompt or
pick Ask me later, the model stays pending and closed. Grok cannot set or change the class. `internal` reaches Grok
and a private share (`access-site`), never a public share. `confidential` reaches neither; only `box-only` (the
owner's own machine) sees it.

## Links, backlinks and the index (0021)

`links:` in front matter (`supersedes`, `relates` or any lowercase kind) and `[[ID]]` in text both resolve at build; a
link to a node that does not exist is a hard error naming the file and line. `about` (model anchors) and `external`
(external references) are not node links. The build derives backlinks and `superseded_by` (a read-only status
`superseded`, shown with a bar marker and its label) and writes them to `.index.json` in the site output; they are never
written into the Markdown. `python -m steve_docs index PROJECT` writes `docs/.index.json` for the owner's folder
(profile `box-only` unless `--profile` says otherwise). Under any profile, hidden nodes are absent from the index and links
to them are only counted (`hidden_links`). Archives skip dotfiles, so `.index.json` never travels in a `.steve.zip`.

## Read-only connector tools (0023)

`steve_docs/connector.py` backs four tools that Grok and the local MCP bridge get with the CAD tools
(`src/steve_desktop/docs_tools.py`): `docs_list` (filter by type, tag or meta), `docs_get` (front matter, resolved Markdown,
links, backlinks, pin), `docs_query` (`where` over type/tag/status/class/`meta.<key>`, text search, `document_id: all`) and
`docs_status` (counts; stale, contradicted and unchecked lists with `stale_because`). Every read is under the
`connector-grok` profile (public and internal, D3), and the model's own class must allow Grok too. A hidden node reads the same
as a missing one. A docs tree that does not build returns a generic error, because build messages can name hidden nodes.
There are no write tools.

## export-tree (0024)

`python -m steve_docs export-tree PROJECT OUT --profile NAME [--check]` writes a stable folder (`manifest.json`, `nodes/`,
`data/`, `.index.json`, `params.json`, `model/`) for one profile, atomically and idempotently; `--check` prints a diff against
the manifest already in OUT (exit 1 when it differs). Excluded items are counts only. It never replaces a folder that is not
an earlier export. The tree is written only on an explicit action, never on save (D6); publishing also writes it to
`public/tree` under the share's own profile. The Grok tools `docs_export_plan` and `docs_export_tree` accept profiles up to
internal, and `docs_export_tree` writes only under a root *name* from `docs-roots.json` in the CADSI library folder
(`{"mac": "<folder>"}`, set by the owner; no path is ever accepted from the caller); with none configured it refuses.

## External file references (0025)

`docs/external/EXT-<name>.yaml` records a file that stays outside CADSI: kind, a root *name*, a path relative to that root,
sha256 and size, class, note. The root name is mapped to a folder only on the owner's machine (`$STEVE_DOCS_ROOTS_FILE` or
`~/.config/steve-docs/roots.json`), never in a project or the repo; an absolute path, `..`, `~`, a drive or a scheme is
refused. A node cites it with `links.external: [EXT-...]`. The build re-hashes reachable files (ok, changed, missing,
unreachable) and lists them in the status report. A node that cites a **changed** file is stale, with `stale_because`
naming the reference (this is the external-change staleness 0027 left out); the recorded sha256 is part of the node's hash, so
re-recording a file and re-pinning clears it. Missing or unmapped files are reported but do not make a node stale. Hidden references (0022) disappear from reports,
the index, exports and archives; exports carry the reference only (id, kind, sha256, size), never the root, path or the file. Nothing is
uploaded or copied; copying under an `external: copy` profile is not built.

## Bulk Markdown importer (0026)

`python -m steve_docs import-md rules|queue FILE PROJECT --parent ID [--classification LEVEL] [--apply]` turns a
`DESIGN_RULES.md` into one `DR-xxx` record per numbered heading and a `q_queue.md` into one `Q-` record per list item that carries
its id. Ids are kept as written. Headings with no id (the "DN" notes) and free-text `q` lines are never given an id; the
dry-run report lists them by line. A repeated id (addenda, later queue updates) is merged into its first record.
"SUPERSEDED by DR-n" becomes `links.supersedes` on DR-n; mentions of imported or existing ids become `[[ID]]`; a round-trip check
undoes the rewrite and compares. Without `--apply` nothing is written; with it, existing nodes are never overwritten and the
default class is confidential. Real pod files are the owner's step; tests use fixtures.

## Rules adapter (0028)

`docs/rules.yaml` (the pod's format, read as data) plus `RULE_CHECKS = {name: fn(f, rule)}` in `docs/checks.py` give a
diagnostics list: `pass`, `fail`, `error` (the check raised) or `not-run` (no function; never a pass). Only `status: active` rules
run. A record cites rules with `meta.rule_ids`, and its rule status is the worst of them (`fails`, `warns`, `not-run`,
`passes`), shown on its page with a shape and a label (octagon "Rule fails", hexagon "Rule warning", square "Rule not run",
circle "Rules pass"). `error` and `warning` keep their meaning; `info` and any other severity (`new_design`, `adapter`) are kept as
written and count as info, never an error (`checks.severity_level`). A rules file the profile may not see (class, default
confidential) produces nothing. The in-app tree maps `fails` to its contradicted marker and `warns` to unchecked; a separate rule marker
there is not built.

## Parameter families (0029)

A dataset with `values.common`, `values.sizes` (S1–S7) and `values.hands` (LH/RH, with a numeric `hand` flag) generates one
`params.py` of numeric overrides per variant: `python -m steve_docs family PROJECT DATASET OUT [--base params.py]`. Only numeric
scalars go into `params.py` (all CADSI reads there); strings and enums stay data-side in `family.json`. A missing cell, a name set
in two places, an invalid name, or (with `--base`) an override the base does not define is an error. The dataset's class decides
who may generate (`--profile`, default the owner's box-only); nothing is written into a CADSI document. Mirrored placement and native
design tables are not built.

## Live viewer embed (0030, share site only)

An `illumination-view` embed may add `view: <name>`; the page gets `data-view` and keeps its static table (the docs build and
the in-app view never run a script). `tools/steve-share/embed_mount.py` mounts it only when publishing: if
`docs/embeds/<name>/embed.yaml` (`classification`, `entry: index.js`) exists and its class passes `visible()` for the share's profile,
its `.js .css .json .glb .png .svg .woff2` files (5 MB in all, no symlinks) are copied to `public/embeds/<name>/` and the pages that use it load
`embed-mount.js`. Missing, unclassified or too-high-class viewers are skipped and the table stays. The viewer itself (the pod's
illumination bundle) is not in this repo.

## q-workflow (0031)

`python -m steve_docs q list|start|review|done|requeue PROJECT [Q-ID] [--note TEXT]` moves a Q record's `meta.status` through
queued, run, for-review, done (a stopped run or a rejected review goes back to queued; done is final). **Hold:** while any Q
record is in `run`, `start` is refused and `list` names it; adding queued items is never held. Each start writes a run-log record
`RUN-<q id>-<n>` (meta.kind `run-log`, numbered, never dated in the id), later moves append timestamped lines, and the log
copies the item's class so it is never more visible. A `docs/.q.lock` file stops two changes at once. These are explicit local commands;
the Grok tools only read (`docs_status` reports the queue by state and the hold). The in-app tree has no q controls yet.
