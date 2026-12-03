# STEVE share (prototype)

A read-only, published snapshot of one STEVE design, for coworkers. A share is a static folder plus one small
Cloudflare Pages Function for comments. It changes only when you publish, and nothing in it can edit the design.

    python tools/steve-share/publish.py PROJECT_FOLDER OUT_FOLDER --name "Docs sample plate"

Run it with the same Python as `tools/steve-docs` (the fork's `src/` and `vendor/` on `PYTHONPATH`; CadQuery for the STEP).

What coworkers get: spin and click the 3D model (a clicked face shows the docs node that covers it, with its notes),
the full docs pages, Distance (two points), Edge (length, or diameter for a circular edge such as a hole), pinned
comments, and a STEP download. Colors are colorblind-safe (blue, orange, yellow, purple) and every state also has a
shape or a label.

## Output

    OUT/public/            what Pages serves: index.html, viewer.js/css, model.glb, model.step, viewer-data.json, docs/
    OUT/functions/api/comments.js   GET/POST/DELETE /api/comments, backed by D1
    OUT/schema.sql, wrangler.toml   D1 table; database_id is a placeholder until the D1 database exists
    OUT/snapshot.json      snapshot id (revision + publish time), tagged on every comment

The docs pages come from `steve_docs.build`, so redacted nodes never ship; publish also scans the output for the
redacted nodes' ids and titles, and for anything listed in `STEVE_SHARE_FORBIDDEN` (comma separated), and refuses to
write the folder if it finds one.

## Comments and identity

A comment is anchored to a docs node id or to a model point (CAD mm) and tagged with the snapshot id. The author is
never typed: it is the Cloudflare Access identity. Set `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` on the Pages project and
the function verifies the Access JWT itself; without them it trusts `Cf-Access-Authenticated-User-Email`, which is only
safe when Access is in front of the site. With neither header the API answers 401. `ALLOW_DEV_USER` is for local runs only.

**Never deploy without an Access application covering the Pages domain (including `*.pages.dev` previews).**

## Local test

    cd OUT && wrangler d1 execute steve-share-comments --local --file=schema.sql
    wrangler pages dev public --binding ALLOW_DEV_USER=me@example.test
    PUPPETEER=<puppeteer-core> node tests/shots.mjs http://127.0.0.1:8788 SHOTS_DIR     # end to end, with screenshots

Unit tests: `python -m unittest discover -s tests` in this folder.

## Viewer bundle

`viewer/viewer.js` is built from `viewer/src/main.js` and three.js (MIT) with `build-viewer.sh` and committed, so
publishing needs no Node.
