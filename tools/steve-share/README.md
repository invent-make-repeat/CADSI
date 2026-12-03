# STEVE share (prototype)

A read-only, published snapshot of one STEVE design, for coworkers. A share is a static folder for
Cloudflare Pages (no Function, no database). It changes only when you publish, and nothing in it can edit the design.

    python tools/steve-share/publish.py PROJECT_FOLDER OUT_FOLDER --name "Docs sample plate"

Run it with the same Python as `tools/steve-docs` (the fork's `src/` and `vendor/` on `PYTHONPATH`; CadQuery for the STEP).

What coworkers get: spin and click the 3D model (a clicked face shows the docs node that covers it, with its notes),
the full docs pages, Distance (two points), Edge (length, or diameter for a circular edge such as a hole), and a STEP download. Colors are colorblind-safe (blue, orange, yellow, purple) and every state also has a
shape or a label.

## Look: the same as STEVE Desktop, review only

The viewer and the docs pages use the app's design tokens (graphite surfaces, Inter, the 40 px top bar, a left browser with the
parts and docs trees, the viewport gradient, a right inspector, the status bar). The top bar says **Review only** and shows
the profile the share was published with (Public or Internal); there is no save, File menu, class change or Grok chat, and
the pages never call an API. Hidden nodes are absent from the trees, the docs list and the pages (the 0022 gate decides before
anything is written). Colour is the blue/orange/yellow/purple set plus shapes and labels, never red against green. Not matched
on purpose: the ribbon, timeline, parameters, sketch and edit tools, the ViewCube and bottom view pill, and the light theme.

## Output

    OUT/public/            what Pages serves: index.html, viewer.js/css, model.glb, model.step, viewer-data.json, docs/
    OUT/snapshot.json      snapshot id (revision + publish time)

The docs pages come from `steve_docs.build`, so redacted nodes never ship; publish also scans the output for the
redacted nodes' ids and titles, and for anything listed in `STEVE_SHARE_FORBIDDEN` (comma separated), and refuses to
write the folder if it finds one.

## Comments (removed for now)

The first prototype let coworkers pin comments (a Pages Function on `/api/comments`, a D1 table, the viewer's Comment tool
and panel). They were removed in patch 0018; restore them from git history (patches 0013-0017 carry the code, and
`git revert` of 0018 brings it back). The D1 database `steve-share-comments` and its rows still exist in Cloudflare,
unbound. **Never deploy without an Access application covering the Pages domain (including `*.pages.dev` previews).**

## Local test

    cd OUT/public && python3 -m http.server 8788
    PUPPETEER=<puppeteer-core> node tests/shots.mjs http://127.0.0.1:8788 SHOTS_DIR     # end to end, with screenshots

Unit tests: `python -m unittest discover -s tests` in this folder.

## Viewer bundle

`viewer/viewer.js` is built from `viewer/src/main.js` and three.js (MIT) with `build-viewer.sh` and committed, so
publishing needs no Node.

## Publishing from STEVE (Share button, File > Share…)

The dialog calls `POST /v1/documents/<id>/share/publish` (src/steve_desktop/cad_share.py), which runs `publish.py` and
then `deploy.py` (Cloudflare Pages direct-upload API; no wrangler needed). The last publish (time, snapshot, link) is
kept in the app's cache folder (`cache/share/<id>.json`), never in the project.

**Cloudflare token.** Never in the repo, a patch, a log or chat, and never shown again after it is saved. Create an
Account-scoped API token with exactly one permission, **Developer Platform / Cloudflare Pages / Edit**, limited to the
one account (no other permission, no zone access). Lookup order, first match wins:

1. The token pasted in Settings → Cloud Storage / Server (encrypted vault, `credentials.dpapi`)
2. The environment variable `STEVE_SHARE_CF_TOKEN`
3. The macOS Keychain item `steve-share-cloudflare` (account `steve`), as already used on existing Macs

Settings is not required when the environment or Keychain already has a token. The account id, Pages project and link
are in `share.config.json` (ids, not secrets; `STEVE_SHARE_ACCOUNT_ID` and `STEVE_SHARE_PROJECT` override them). The
Pages project and the Access application are set up once and are not touched by a publish.

## Viewer features (compared with the Next Gen Pod viewers)

Camera views (iso, front, back, left, right, top, bottom), fit, spin, x-ray, lighting presets and intensity, X/Y/Z
section cuts with flip, a parts and features tree (hide, isolate, filter, show all), distance measure (mm and inches),
edge length and hole diameter, save image (PNG), copy a link to the exact view, full screen, collapsible side panel,
docs notes on click, STEP download. Not carried over because they only make sense for the pod: exploded
view of many parts, variants and tilt poses, furniture fit, finishes, lighting fixtures and lux readings, BOM and cost.
