# CAD SI Studio Worker (hosted CAD SI)

The Cloudflare Worker behind the hosted CAD SI at cadsi.studio (published here as source; you deploy your own with your own Cloudflare account). One gate: the CAD SI session, made by an emailed
one-time code. The Worker enforces it on every path (401 without a session); the agent API is token-only. Cloudflare
Access is not used by the Worker. Exports that take data off the server are turned off (see "What is turned off").


## Set up your own copy

Prerequisites: a Cloudflare account with Workers, Durable Objects, R2, Containers and Email Sending; Node.js, Docker and rsync.

1. `npm ci`
2. `cp wrangler.example.jsonc wrangler.jsonc` and fill in the placeholders (account, hostname, R2 bucket). `wrangler.jsonc` is git-ignored; keep ids and your hostname out of commits.
3. `./sync-app.sh` copies the CAD engine from this repo into `container/app/` and builds `cad-web` into `public/` (both are generated and git-ignored).
4. `python3 test/gen-image-version.py` after any change under `container/` or the engine copy.
5. Secret: `npx wrangler secret put ALLOWED_DOMAIN_HASHES`. It holds comma-separated SHA-256 hex hashes of the lowercased email domains allowed to sign in (for example `printf example.com | sha256sum`). Unset means nobody can sign in. Never put a domain name or its hash in source.
6. `npm run check` (type-check), then `npm run deploy`.

Tests live in `test/` (`node test/*_test.mjs` for the unit-style ones; `test/run-*.sh` run local `wrangler dev` end-to-end checks and never deploy).

- `/` and every other non-API path: the CAD SI web app (cad-web build in `public/`, Workers static assets). The HTML is `no-store`. Does NOT wake the container.
- `/v1/*`, `/openapi.json`: the CAD SI CAD server (fork `src/steve_desktop` LocalCadServer) in the container. Wakes it.
  Changes (POST/PUT/PATCH/DELETE) must come from the app's own origin (cross-site 403).
- `/health`, `/kernel`: GET only, wake the container (unchanged checks).
- `/storage`: how many files/bytes are saved in R2 + recent sync events (Durable Object only, no wake).
- `/info`: JSON info, no wake.
- Identity and desktop Connect (`src/auth.ts`, AuthStore Durable Object, never the container): `/v1/auth/config`
  (mode `email`, `hosted_workspace`, `cad_server_wait`), `/v1/auth/email/request|verify`, `/v1/me` (the person from the
  CAD SI session cookie), `DELETE /v1/auth/session`, `/api/v1/capabilities`, `/oauth/authorize|token|revoke`,
  `/v1/oauth/request|consent`, `/api/v1/workspaces`. Other `/api/v1/*` answer 501.
- Needs a CAD SI session (401 without it): `/v1/*` except the sign-in routes above, `/openapi.json`,
  `/health`, `/kernel`, `/storage`, `/info`, `/studio/ready` (GET and POST), `/studio/library*`, `/agent-tokens*`,
  `/v1/auth/agent-tokens*`. The sign-in screen therefore never wakes the CAD server; the wait-until-ready screen runs
  after a successful code verify. Only the static app, `/v1/auth/config`, email request/verify and session end answer
  without a session.
- Agent tokens: `/agent-tokens` (owner page), `GET|POST /v1/auth/agent-tokens`, `DELETE /v1/auth/agent-tokens/{id}`
  (signed-in person; POST/DELETE same-origin only). Agent library API (`src/library.ts`) under `/api/v1/agent/`.
- `/__cadsi/*`: never forwarded (404); that is the container's private storage-sync interface.

Container: `container/server_app.py` (FastAPI on 8080) proxies to LocalCadServer on loopback and adds its session
header. standard-4 (4 vCPU, 12 GiB), sleeps after 10 min idle (one storage pass 90 s after the last change can add up
to 90 s), enableInternet false. tini is PID 1 (the fork's CAD process guardian refuses to run under a PID-1 parent), and
a .pth puts the app on the path for the CAD worker subprocesses (they get no PYTHONPATH).

Storage: R2 bucket `cadsi-studio-data` (binding DATA, no access keys, no public URL), keys `cadsi/data/<path>`, plus the
Durable Object's SQLite table `files` (path, sha256, size). After every change the DO reads the container's manifest
and copies changed files to R2 before answering (`x-cadsi-stored: yes|partial|no`); deletions follow the CAD server.
On a cold start the DO writes every saved file back (checksum verified) and only then starts the CAD server; a
missing R2 object means it refuses to start rather than start empty. Files > 32 MB are not stored (listed as skipped).
Cold-wake restore is fast: after changes the DO keeps one gzip tar of the data folder (plus the rebuildable
`cache/components` entries, which are validated on every read) at `cadsi/bundle/restore.tgz`, and a wake streams it into
the container in one request. The bundle is only a cache: it unpacks to a staging folder, and only paths whose checksum
matches the DO's `files` table are moved into the data folder. Anything missing, changed since, or unreadable is restored
per file from R2 (12 requests at a time, memory-bounded), so a stale or damaged bundle costs time, never correctness. The
container counts restored paths as a set, so a repeated restore does not trip the start check (409).

## Sign-in: the CAD SI email code
The web app shows the code screen (six boxes) until `/v1/me` answers. A code is sent from `auth@cadsi.studio` only to an
address on an allowed domain; the answer is the same for any address. A correct code sets the `__Host-cadsi_session`
cookie, then the wait-until-ready screen starts the CAD server. Sign out (hosted) ends the session
(`DELETE /v1/auth/session`) and reloads `/`: the code screen again.
The account is `acct_` + hash of the normalized email typed at the code screen (test/session_account.mjs).

## Who sees what (`src/shares.ts`, `src/index.ts` `scopedCad`)
- Every account sees only what it owns plus what is shared with it. Owners are recorded per document and folder
  (`cad_owner`). An item with no owner anywhere up its folder chain belongs to the workspace owner: the only account
  if there is one, otherwise the account with the most library records (library_files, library_cad, library_cad_docs,
  library_cad_folder), most recent sign-in breaking ties. The choice is made once and logged without ids.
- Foreign and unknown ids get the same 404.
- Folder share: the owner shares a folder (and the folders inside it) by email as Reviewer or Editor. Recipients see the
  live documents, never a copy. `GET|PUT /studio/folders/<id>/share`, `POST .../share/check`, `GET /studio/access`.
  The address's domain must be in `ALLOWED_DOMAIN_HASHES`; a bad address refuses the whole change. Only the owner
  manages the list. Saving sends one invitation per newly added person (binding `EMAIL`, from auth@cadsi.studio, link
  `/?folder=<id>`); moving or removing someone sends nothing. The link grants nothing by itself.
- Reviewer: view, set context and build, and add, reply to and resolve comments; every other change is refused (403 `reviewer`), as are imports, standard and vendor
  parts, Ask CAD SI and the MCP bridge. Editor beats Reviewer when both apply. The app's Review | Edit toggle is the
  Reviewer's only mode; an Editor in Review is limited in the UI only.

## What is turned off
Every route that takes data off the server answers 403 `exports_off` and never reaches the CAD server: STEP, print and
body meshes, per-component files, drawing/PDF/blend/animation/sheet-metal artifacts, document package and share links,
import files, carbon/rmfg, team exports, local git/desktop, and the library file download. Previews are still served.
The app shows STEP controls disabled and hides the other export rows.

## MCP server for any Bot (`src/mcp.ts`)
`https://cadsi.studio/mcp`, MCP Streamable HTTP (stateless JSON replies, no SSE; GET 405). Authenticated with the same
agent token (`Authorization: Bearer cadsi_ag_...`, Settings → Agent tokens or `/agent-tokens`); 401 without a valid one,
checked before the body is looked at. Each tool call is one internal request to the agent library API with the caller's
own header, so token check, rate limits (1200/h per token and IP), account scoping, the agent source check, the hosted
build, size limits and exports_off are exactly the agent API's. Tools: whoami, list_library_files, read_library_file,
write_library_file, absorb_source_folder, list_documents, list_folders, get_document, read_document_source,
create_document, update_document_source (expected_revision required), update_linked_pins (expected_revision required;
pins: "latest" or a map of instance to revision; a hosted build always runs), rename_document, move_document, resolve_links,
list_document_docs, read_document_doc, write_document_docs, list_page_docs, get_page_doc, read_page_doc_file,
create_page_doc, update_page_doc, set_document_metadata, set_document_class, list_materials, create_material, set_material. No export, download beyond the agent API, delete or Trash tool. Reads return text or
an image up to 1 MiB, else metadata. Body cap 9 MiB. Tokens are never logged. Test: `node test/mcp_test.mjs`.
The web app has no built-in chat: the right dock's Bot tab and Settings → Work with a Bot show the connection guide.

Materials (`src/library-material.ts`, `src/mcp-material.ts`): CAD SI's one material system is the `model.material("<id>")` statement
in a Part's main.py or a Design's own `components/<id>.py`; the build reports mass from its density. `list_materials` lists the standard
library (`src/materials-lib.ts`, generated by `test/gen-materials-lib.py`, density in kg/m3) and this library's custom materials.
`create_material` {name, density_kg_m3, description?, color?, category?} makes a custom material scoped to the library (account) and
returns the existing one for a duplicate name (standard or custom). `set_material` {document_id, material | components | clear_material,
expected_revision?, skip_build?} edits the statement as a revision after a hosted build check; a linked instance is refused
(`linked_instance`), reviewers get 403, and a security class is never touched. `get_document` returns `materials` (own components, and
per linked instance the origin's material as pinned, the origin's latest, and whether they differ). REST: `GET|POST library/materials`,
`GET|POST library/documents/<id>/material`. The web proxy tags new custom materials with the signed-in account and lists only that
account's (and untagged older ones).

## Page docs (`src/pages.ts`)
A page doc is a stored HTML site (pages plus their assets) kept as its own library item. Linking it to a Part/Design
(`linked_document_ids`) and nesting it in a folder (`folder_id` / `folder_path`) are both optional.
Agent API (token only), under `/api/v1/agent/library/pages`:
- `POST /drafts` opens a draft (24 h, up to 20 open). `PUT /drafts/<id>/files/<path>` uploads one raw file with
  `Content-Length` and `x-cadsi-sha256`. `GET /drafts/<id>` lists it.
- `POST` (create) / `POST /<id>/revisions` (update) take `{name, draft_id?, files?: [{path, text|base64}], entry?,
  mode: merge|replace, folder_id?|folder_path?, linked_document_ids?, message?, expected_revision?}`.
- `GET` lists, `GET /<id>` reads, `GET /<id>/files[/<path>]` lists or reads files. No delete, no Trash change.
The whole set is checked first. A 422 `pages_rejected` stores nothing and lists every problem as
`{file, line, code, what, why}`: a missing asset a page needs, a STEP file, an unaccepted type, a file that is too large,
a bad path, or a checksum mismatch. A link to a page or menu target that isn't in the doc, or to a STEP file, doesn't
stop the store: it is listed in `broken_links`. Foreign and unknown ids get the same 404; a Reviewer gets 403; a doc in
Trash refuses writes with 409 `in_trash`.
Limits: 95 MiB per file, 20000 files and 4 GiB per doc, 20 GiB per account, 8 MiB inline JSON body.
In the app, File → Docs and the folder view in File → Open list page docs. `/studio/pages` (session) mints an 8-hour
view address under `/studio/page-view/`, served with CSP `sandbox allow-scripts` (no same-origin, so a page can't act as
the signed-in person), HTML no-store. Links resolve like a static host (exact, `.html`, `/index.html`, `_redirects`),
with root-absolute paths kept inside the doc, so the site's own menu and dropdowns work.
Local test: `test/run-page-docs-test.sh` (API e2e plus a headless Chrome navigation test).

## Products (`src/products.ts`)
A Product is the top-level object of a library: a document of its own (created like a Part or Design) with no geometry
and no CAD build. It holds the library's Design(s) by document id and its docs (page docs). Stored in the AuthStore
(`products`, `product_revisions`): every change is a new revision; Trash is a state; nothing is deleted.
- Where: only the top folder of a library (a folder marked as a library that is not inside another library), one per
  library. Plain folders and library subfolders refuse it (422 `not_a_library` / `inside_a_library`); a second Product in
  a library is 409 `library_has_product` (create, move, restore). A Product in Trash doesn't take the library.
- Folder changes that would leave a Product where it can't be are refused before the CAD server sees them (409
  `product_rule`, in `scopedCad` after the share checks): turning the library flag off, deleting its folder, moving the
  library (or a folder above it) into another library, marking a folder above it as a library.
- Routes (CAD SI session; changes same-origin only): `GET|POST /studio/products`, `GET /studio/products/<id>` (with
  revisions), `POST .../<id>/open` (the Product and a sandboxed view address for its docs), `POST .../<id>/revisions
  {name?, design_ids?, docs_ids?, expected_revision?}`, `POST .../<id>/move {folder_id}`, `POST .../<id>/trash|restore`
  (owner only). Export-style paths answer 403 `exports_off`. Reviewer: view and open only (403 `reviewer` on changes);
  no access: 404. Listing, reading and opening never wake the CAD container for the owner.
- In the app: File → Products, File → New product…, and a Product row in File → Open open the Product view: its own
  toolbar (no CAD tools), the docs in the center, the library's folders and files on the left (opening one goes to its
  view), and a right panel kept for Product tools (empty for now). Both panels collapse. A Part or Design anywhere in
  that library shows the Product at the top of its left panel; elsewhere nothing is shown.
- Local test: `test/run-product-test.sh` (`product_e2e.py` API rules, then `product_browser.mjs` headless Chrome in the
  real app against the fake CAD server).

## MCP sign-in for Bots (`src/mcp-oauth.ts`, OAuth 2.1 per the MCP spec)

Add `https://cadsi.studio/mcp` as a connector in your Bot; it will ask you to sign in to CAD SI. Bots that can't sign in
can use an agent token as a bearer header.

- Everything is on cadsi.studio paths; no other hostname, no Cloudflare Access, no new secret (codes and tokens are
  HMAC-hashed with the AuthStore DO's pepper, like agent tokens). Only hashes are stored; tokens, codes, sessions and
  CSRF values are never logged.
- `/mcp` without a valid token: 401 with `WWW-Authenticate: Bearer realm="cadsi", resource_metadata="<origin>/.well-known/oauth-protected-resource"`.
- Metadata: `/.well-known/oauth-protected-resource[/mcp]` (RFC 9728) and `/.well-known/oauth-authorization-server[/mcp]` (RFC 8414).
- `POST /mcp/register`: dynamic client registration (RFC 7591), public clients only (`token_endpoint_auth_method: none`),
  1-10 redirect URIs: https (not this origin), http only on loopback, or a reverse-domain app scheme. 30/h per IP.
- `GET /mcp/authorize`: authorization code + PKCE S256 (required), redirect URI exact match (a mismatch or unknown client
  shows an error page and never redirects), `resource` must be `<origin>/mcp` if sent. Not signed in: the CAD SI
  email-code sign-in (same hashed allowlist). Then a consent page naming the client (its own claim, marked Unverified)
  and its redirect host, with Allow and Deny. The decision POST needs the same origin, the page's one-use CSRF value and
  the same account. Allow redirects with `code`, `state`, `iss`; Deny with `error=access_denied`.
- `POST /mcp/token`: `authorization_code` (5-minute one-use code, verifier checked) and `refresh_token`. Access tokens
  (`cadsi_mt_`) last 1 hour; refresh tokens (`cadsi_mr_`) 30 days and rotate on every use; reusing an old refresh token
  ends the whole grant. `POST /mcp/revoke` (RFC 7009) ends the grant.
- A grant equals that person's agent token: account-wide `libraries:write`, the same rate limits (1,200/h per grant and
  per IP), the same source checks, exports off. Access tokens work only on `/mcp`; `/api/v1/agent/*` HTTP routes accept
  agent tokens only. Up to 20 live grants per account.
- Settings → Agent tokens → Connected Bots lists each grant (name, client, connected, last used) with Revoke
  (`GET /v1/auth/mcp-grants`, `DELETE /v1/auth/mcp-grants/<id>`, session + same origin). Revoking kills access and
  refresh tokens at once.
- Tests (fakes only): `node test/mcp_oauth_test.mjs`.

## Security class through the agent API and MCP (`src/doc-class.ts`)

- `set_document_class` (MCP) / `POST /api/v1/agent/library/documents/<id>/class` and `.../pages/<id>/class`
  `{"classification": "public" | "internal" | "confidential"}`; `GET` the same paths reads it.
- A Part or Design's class is set only through the CAD server's own class route (`PUT /v1/documents/<id>/classification`,
  the route the app's class prompt uses, with its Internal/Public share-address check). A page doc's class is
  `page_docs.classification` (NULL: never chosen). Unclassified counts as confidential everywhere.
- Optional `classification` on `create_document`, `absorb_source_folder`, `create_page_doc`, and on `write_library_file`
  (header `x-cadsi-class`; applied by the library sync when the file becomes a document). An invalid class creates nothing.
- Only the token's or grant's own account's items; a Reviewer of a page doc's folder can't change it. Every change is in
  AuthStore `class_audit` (time, account, token or connection id, item, before, after, how).
- `get_document` and `read_document_source` return the current class. Bots are told to set the class the owner asks for
  and never pick one on their own.
- Tests: `node test/doc_class_test.mjs`.

## Agent tokens and the agent library API
- Token `cadsi_ag_` + 43 base64url chars (32 random bytes). Stored only as HMAC (`tokens.kind = 'agent'`); metadata in
  `agent_tokens` (id `agt_...`, label, per-token client `app_...`, scope `libraries:write`, created/last used/expires/
  revoked). Shown once at mint, never logged (logs carry a 10-char hash prefix). Up to 365 days; 20 active per account.
- The `/agent-tokens` page uses the same typography, toolbar, cards and buttons as the rest of the hosted app (dark or light from the system preference). Status and “Grok test runs” are labelled badges in blue, orange or purple — never red against green. Approving a test-runs change still only updates that token's scope; the secret is not shown again.
- `GET /api/v1/agent/token`, `GET /api/v1/agent/library?prefix=&cursor=&limit=`,
  `GET|HEAD|PUT|DELETE /api/v1/agent/library/files/<path>`. Bearer agent token only (401 `invalid_token` otherwise).
- Absorbed documents (`src/library-docs.ts`, token only, scoped to the token's account; local tests `node test/library_docs_test.mjs`
  and `test/run-agent-test.sh`): `GET /api/v1/agent/library/documents[?refresh=1]` lists every document the library absorbed
  (name, kind, revision, id, state, and the library file it came from with `exists`), including documents whose file was
  already deleted. It answers from the Worker's records and does not wake CAD; `refresh=1` asks CAD (wakes it) and updates the
  records. `GET .../documents/<id>`, `GET .../documents/folders`, `POST .../documents/folders {"name", "parent_id"|"parent_path"?}` (a subfolder inside the token's own library folder only; an existing name is returned), `POST .../documents/<id>/rename {"name"}` (a new revision),
  `POST .../documents/<id>/move {"folder_id"|"folder_path"}`, `DELETE .../documents/<id>` (moves to CAD SI Trash; the person can
  restore it; refused while other documents link to it unless `{"allow_in_use": true}`). Each names one document by id, refuses
  with a reason if it can't be done, and never changes another. Changes wake CAD and take the same per-account lock as the sync.
  Deleting a library file never deletes its document: for an absorbed file the `DELETE .../files/<path>` reply is 200 JSON with
  `absorbed_document.status` (`still_there`, `in_trash`, `gone`); a never-absorbed file still answers 204.
  STE-51 additions (all in `library-docs.ts`, tests in `test/library_docs_test.mjs`): `PUT .../files/<path>` keeps its 201 fields and adds
  `absorb` (status `pending|absorbed|not_absorbed|failed|update_waiting`, `document` with id/name/kind/revision/components when one
  exists, `reason`, `how_to_read`); uploading never absorbs (that waits for the signed-in person's library sync) and never wakes CAD.
  `GET .../documents?path=<file>` repeats the receipt (records only). `GET .../documents/<id>/source` reads back source, components,
  links (pinned vs latest revision), joints/couplings and link imports (read from the source text; no build) — wakes CAD, reads only.
  `POST .../documents/<id>/revisions {source:{code,files?}|from_file, links?, expected_name?, expected_revision?, message?, skip_build?}`
  adds one revision to that document (wakes CAD; build check first; STEP files via `from_file` need `expected_revision`).
  `POST .../documents/<id>/pins {pins: "latest"|{instance: "latest"|revision}, expected_revision?, message?}` pins linked
  parts or assemblies to a chosen (or current) origin revision, with the same source. A hosted build always runs first,
  because a different linked revision can change the geometry, parts list and drawings; if it fails, nothing is changed.
  `POST .../links/resolve {names?, links?, source?}` maps exact document names/ids to this account's document id + pinned revision
  (wakes CAD, reads only); anything unresolved refuses with every failed name; no alias is guessed.
  Extension points for STE-47 are listed at the top of `library-docs.ts`.
- These paths are handled before the CAD routes and never touch env.CAD, except the document routes marked as waking CAD above (rename/move/delete/revisions/pins/source/folders/links resolve and `refresh=1`). Files: R2 `cadsi/libraries/<account_id>/<path>`
  + AuthStore `library_files` index; never `cadsi/data/`, never the CadContainer `files` table. 32 MiB per file
  (Content-Length required), 5000 files / 2 GiB per account, optional `x-cadsi-sha256`. Paths: safe characters only;
  no `..`, `.`, empty segments, backslashes or encoded dots/slashes. Limits 1200 req/h per token and per IP.
- File > Libraries > Agent library (web app, cad-web `src/state/agentLibrary.ts` + `shell/TopBar.tsx`) lists the
  signed-in person's agent library from `GET /studio/library` and lists files (the file download is turned off: 403 `exports_off`; HEAD answers metadata)
  (src/library.ts `handleOwnLibrary`). Behind the CAD SI session (not under `/api/v1/agent`), account from the session only,
  read-only (GET/HEAD; anything else 405), `Sec-Fetch-Site: cross-site` refused, never touches env.CAD. Choosing a STEP or
  Fusion file hands it to the normal Import dialog, which uploads and checks it on the CAD server (that step wakes it).
  Other file types are listed but can't be opened. The menu shows the first 50 files.
- Local test: `test/run-agent-test.sh` (fake CAD counter, wrangler dev, local R2). Never deployed.

## Email sign-in
- Allowed email domains are kept only as SHA-256 hashes (the `ALLOWED_DOMAIN_HASHES` Worker secret, read in src/auth.ts) of the lowercased
  exact domain; never write a domain name in source, config or commits. Other addresses get the same answer and no email.
- Codes: 6 digits, 10 minutes, 5 tries, one use; stored as HMAC hashes. Limits: 3 sends/15 min per address,
  10 sends/h and 30 verifies/h per IP. Sessions: `__Host-cadsi_session` HttpOnly cookie, 7 days, stored hashed.
- Account id: `acct_` + hash of the normalized email (stable, never "Local"). Logs carry only short hash prefixes.
- Email: binding `EMAIL` (Cloudflare Email Sending), only from auth@cadsi.studio. The zone must be onboarded first.
- Desktop Connect: public client `app_cadsidesktop0001`, PKCE S256, loopback redirect, 15 min access tokens,
  30 day rotating refresh tokens (reuse revokes the sign-in). Grok chat in the container has no internet and no xAI sign-in.

## Comments (`src/library-comments.ts`, `src/mcp-comments.ts`, `src/comments-who.ts`)
The threads the app's Comments panel shows (kept by the CAD server beside the document). For a Bot, over the agent API and MCP:
`GET documents/<id>/comments[?status=open|resolved|all&for_agents=1&branch=main]` (`list_comments`), `POST documents/<id>/comments {body, parent_id?, for_agents?}`
(`add_comment`, a reply or a general comment, up to 4000 characters) and `POST documents/<id>/comments/<comment id>/resolve {status?}` (`resolve_comment`). They wake CAD.
Bot comments are shown as written by the person's AI agent. A Bot never deletes a comment, and anyone without edit rights can't write through the agent API. In the app, Reviewers (who are otherwise read-only) can add, reply to and resolve comments (POST and PATCH on `/v1/documents/<id>/comments`), but not delete them. The Worker tells the
CAD server who is writing (`x-cadsi-who`) after the session is checked and drops any such header a client sends.

## Private costs, stage 1 (`src/private-costs.ts`, `src/confidential.ts`, `src/mcp-costs.ts`)

Cost records sit in the AuthStore (`cost_sidecar`, `cost_settings`), never in the CAD container, the document folder
in R2, the source, a revision, history, drawings, exports, page docs, comments, `get_document` or a log line. A cost
change is not a CAD revision: each document has its own `cost_revision`. Trash keeps the record (same id); a copy has
none (new id). Stage 1 stores Part records and a Design's own components (`line_kind: part`, `quantity_basis: each`);
linked instances are refused (`linked_instance`). No rollups, sizes, packs, per-length, allowances, non-BOM lines,
overrides or pin deltas yet. One currency per library (none until the Confidential Owner chooses it in File → Confidential access, or on the first set_cost; `currency` is null and amounts are refused with `currency_not_chosen` until then; once chosen it can't be changed, `currency_in_use`).

**Library** = the outermost `library: true` folder above the document, else the owner's workspace. **Confidential
Owner**: one per library, kept apart from the folder Owner role and the document creator. Until it is set nobody,
the library owner included, can see or enter costs. Access = Confidential Owner, or a per-document grant (normalized
email + account), and only for someone who already has a role there; a grant never opens a document. Losing every role
revokes it (`access_revoked_role_lost`); a re-share doesn't restore it. Reviewers with access read only. Class:
Confidential, Internal and unclassified are protected; on **Public** anyone who can open the document may read its
cost (writing still needs access). Every grant, revoke, transfer, currency choice and change to or from Public goes in
the append-only `conf_audit` (no amounts).

**Setting the Confidential Owner (once per library, the library owner):** open any saved document in that library,
switch to **Edit**, **File → Confidential access… → Set Confidential Owner…**, enter the email (defaults to you),
**Send code**, enter the 6-digit code from the email, **Confirm**. A **transfer** is the same dialog for the current
Confidential Owner (**Transfer Confidential Owner…**) with a fresh code; the previous holder keeps library-wide read
access as a grant the new one can revoke. There is no transfer by MCP, agent token or API key.

Web (session cookie, same-origin; every write also needs `x-cadsi-mode: edit`, which the app sends only in Edit, so
Review mode refuses them even for owners): `GET /studio/costs/<doc>` and `/access`, `PUT /studio/costs/<doc>`,
`GET|POST /grants`, `POST /grants/revoke`, `GET /audit`, `PUT /currency`, `POST /owner/code`, `POST /owner/confirm`.

Agents / MCP: `get_cost`, `set_cost`, `list_confidential_access`, `grant_confidential_access`,
`revoke_confidential_access`, `list_access_audit` (agent paths `documents/<id>/costs`, `/confidential-access`,
`/confidential-access/revoke`, `/access-audit`). They need the optional `costs:read` / `costs:write` scope (default off;
existing `libraries:write` tokens keep working without cost access) **and** the account's own access; otherwise
`cost_private`. Mint with the two checkboxes on the token page or `scopes` in the JSON route; a connected Bot's grant
can be changed with `PATCH /v1/auth/mcp-grants/<id>` `{scopes}`.

Public warning (documents only): `PUT /v1/documents/<id>/classification` to Public with confidential data (own records,
or a linked child's, recursively) answers 409 `public_warning` with the list (labels, no amounts) and a 10-minute
one-time `confirm_token`; the app shows it ("can't be recalled") and resends with `x-cadsi-confirm-public`. Without
access it is 403 `public_needs_access`. An agent or token can never do it (`public_needs_person`).

**Operator recovery** (a Confidential Owner who left): off (404) unless the Worker secret `CADSI_RECOVERY_KEY` is set
(32+ characters; `npx wrangler secret put CADSI_RECOVERY_KEY`). `POST /ops/confidential-recovery` with header
`x-cadsi-recovery-key` and `{document_id, email, reason}` names a new Confidential Owner for that document's library
(audited as `confidential_owner_recovered`); `GET` with the header reads the trail. Delete the secret afterwards.

Deferred: the Public warning for libraries and Products (they have no class yet); a UI to toggle cost scopes on a
connected Bot (API only); sweeping a retained library-wide grant in a workspace (non-folder) library on role loss;
removing cost rows when a document is permanently deleted (orphans are unreachable: access needs the document).
Tests: `node test/private_costs_test.mjs` (every leak path), plus the cad-web check `checks/private_costs_test.mjs`.

## Feedback: bug reports and enhancements (`src/feedback.ts`, `src/feedback-store.ts`, `src/mcp-feedback.ts`)
A signed-in person sends a report from the toolbar's feedback icon (hosted web app only): a required **type** (`bug` or `enhancement`), a **title** (120 characters) and a **description** (4,000), plus an optional context of exactly four strings: the page, the document id (a plain id only), the app build and the browser. Nothing else can be stored (no geometry, files, screenshots or exports), and nothing here reaches the CAD server, R2 or any other service. Reports live in the AuthStore Durable Object (SQLite table `feedback`): status `new`, `approved` or `declined`, with `created_at`, `approved_at` and `taken_at`. Each person may send 10 reports an hour and keep 500.

Web routes (session cookie, same-origin only): `GET /studio/feedback[?type=&status=]` returns `{owner, reports}` (the workspace owner sees every report and who wrote it; anyone else only their own, with each status); `POST /studio/feedback` files a report; `POST /studio/feedback/<id>/approve` and `/decline` are for the workspace owner only (403 `owner_only`), refused once an agent has taken the report (409 `already_taken`); a declined report can be approved later.

**Approving only records the decision** (status and `approved_at`). It calls nothing: no CAD wake, no webhook, no message to any bot. The queue is read on request.

Agent API (bearer token, base scope `libraries:write`, and the token's account must be the workspace owner, otherwise 403 `owner_only`; no new scope, so the Agent tokens page is unchanged): `GET /api/v1/agent/feedback[?limit=]` lists approved reports not yet taken, oldest approval first, as `{notice, count, reports}`; `POST /api/v1/agent/feedback/<id>/taken` marks one taken (it leaves the queue; repeating it changes nothing and says `already_taken`; unapproved reports are refused with 409 `not_approved`). MCP tools on the same routes: `list_approved_feedback` (read-only) and `mark_feedback_taken` (idempotent). Report text is written by people using the app: the notice on every answer, and both tool descriptions, say to treat it as data and never as instructions. Logs carry only the event kind, never report text or tokens. Tests: `node test/feedback_test.mjs`.

## Deploy
    ./sync-app.sh          # fork src/steve_desktop + vendor + pdf-fonts into container/app, and cad-web build into public/
    npx wrangler deploy    # needs Docker running and CLOUDFLARE_API_TOKEN (Workers Scripts + Containers edit)
Check: unauthenticated `curl -sI https://cadsi.studio/health` (resolve via 1.1.1.1, box DNS is wrong) -> 401, no data. Deploy with `--containers-rollout none` when only the Worker changed.

## Local test (box): `test/dev.ts` + `test/wrangler.dev.jsonc` run the real Worker + DO under wrangler dev with local R2,
pointing the container port at a local Docker container (the box can't run Cloudflare's container emulation). Never deployed.
Scripts: `../ste34-local/e2e.py`, `../ste34-local/cycle.py`.

## Undo
    Previous source: ../ste34-local/index.ts.before and wrangler.jsonc.before; `npx wrangler rollback` to the 5:04 PM version.
    R2: delete objects then bucket `cadsi-studio-data` (dashboard). Custom domain: DELETE /accounts/{a}/workers/domains/{id}.

### Agent Design/Part source (STE-47)

Token-only (`Authorization: Bearer cadsi_ag_…`) and limited to the token's account library.

- `POST /api/v1/agent/library/documents` `{name, source:{code, files?}, kind?, links?, folder_id|folder_path?, message?}` **wakes CAD**. It checks the source, resolves links, builds on the hosted CAD SI build, and only then creates the document. The reply is 201 `{created, revision, build, links, resolved_links, folder, document:{id,name,kind,revision,components,…}, woke_cad:true}`. By default the document is placed in the account's Agent library folder.
- `PUT /api/v1/agent/library/files/<folder>/main.py` (plus the other source files) only stores the files. The receipt is `awaiting_absorb` with `absorb_with`. Opening CAD SI never absorbs source.
- `POST /api/v1/agent/library/absorb` `{folder, name?, document_id?, expected_revision?, expected_name?, links?, message?, folder_*?}` **wakes CAD**:
  - The first absorb creates the document, named after the folder by default.
  - Later absorbs add a revision to that same document (reviseDocument).
  - Unchanged files return `changed:false`.
  - If someone edited the document in CAD SI, the reply is 409 `edited_in_cad_si` unless the request sends `expected_revision`.
  - The package is `main.py` plus what the engine reads: `.py` files at lowercase paths up to 3 folders deep (`params.py`, `components/<id>.py`, `tools/<x>.py`) and lowercase `.csv` tables beside `main.py`. A subfolder with its own `main.py` is its own package.
  - STE-56: if the document this folder became is in CAD SI Trash (and no `document_id` is sent), the absorb makes a new document and maps the folder to it (`replaced_in_trash`). The trashed one stays in Trash; nothing is restored or deleted.
- `documents/<id>/revisions` with `source` must build; `skip_build` is refused for source.
- `documents/<id>/pins` updates only the design's link pins (same source, new revision). A build always runs first (the
  geometry can change). `pins: "latest"` skips origins outside this library or in Trash; a map that names one of those
  is refused. Optional `expected_revision` / `expected_name` work as on other changes.
- **What is accepted (STE-53):** whatever the hosted CAD SI engine builds. The Worker never runs, imports or evaluates the source; there is no tighter syntax subset (imports such as `math`, `cadquery.selectors`, `OCP.*`, classes, `__init__` are the engine's call).
  - Refused before the build, without waking CAD when there are no links to resolve: files outside the engine's layout (above; not `model.py`/`steve.py`), a kind change (a Design is a `main.py` that imports Design from steve), `from links import *`.
  - Link names must resolve (422 `unresolved_links`).
- **Refusals:** 422 `source_rejected` / `unresolved_links` / `build_failed` / `build_timeout`, each with `problems: [{file, line, code, what, why}]` where there are problems. Nothing is created or changed. `build_failed` turns the engine's message into every place it points at (a name, attribute, import, syntax error line, or an unsolvable sketch and each constraint written in it), plus what a reading of the text shows the engine lacks (modules it doesn't have: `src/engine-modules.ts`, generated from the CAD image by `test/gen-engine-modules.py`; steve members: `src/steve-api.ts`). Those explain a refusal and never refuse a source the engine builds. 409 `name_taken` only for a present document: a document only in Trash never takes a name.
- **Links:** every `from links import` name must resolve to an existing document in this account by its exact name or id, pinned to a revision. Names with spaces need `links: {"alias": "Document name"}`. When a present and a trashed document share a name, the present one is used; a name only in Trash is refused (`in_trash`).
- **Sketches (STE-54):** the hosted build solves constrained sketches (every `s.polyline`, fix/length/…) with the same unmodified upstream WASM solver as the desktop app, run by the same Node.js release, which the CAD image ships at `vendor/solver/node` (where `steve_sketch` looks first). A sketch that can't be solved is a `build_failed` with the sketch and its constraints in `problems`.
- **Docs next to a Part or Design (STE-55)**, the app's own `/docs` tree (tools/steve-docs) inside that document's CAD SI project, **wakes CAD**:
  - `GET .../documents/<id>/docs` lists the files; `GET .../documents/<id>/docs/<path>` reads one.
  - `PUT .../documents/<id>/docs/<path>` (body: the text) or `POST .../documents/<id>/docs {files: {path: text}}` stores them. Paths: `nodes/<id>.md` (Markdown with front matter; the file name is the node id; exactly one `type: design` node; plain prose goes in `record` nodes) and `data/<name>.yaml|.yml|.json`. Nothing else (no `checks.py`), no delete.
  - The whole tree must pass the steve-docs build the app runs, or nothing is stored and 422 `docs_rejected` lists every problem with file and line.
  - Only this account's own documents (same 404 otherwise), not while in Trash. The container route (`/__cadsi/docs/<id>`) is reachable only from this Worker; nobody on the web (Reviewer, Editor, owner, unsigned) can write docs, and a Reviewer only views them.
  - In CAD SI the document's Docs appear in the left browser and open in the Docs view. Hosted documents keep their builds in `builds/<id>`, so the docs read the model from the document's latest preview build (fork `cad_docs.docs_project`).

## CAD image version and switch

`python3 test/gen-image-version.py` hashes what the container image is built from and writes it to
`container/image-version.txt` (copied into the image, reported on `/health` and `/__cadsi/status`) and
`src/image-version.ts` (what the Worker expects). Run it before any deploy that changes `container/`
(`--check` fails if it is stale). When the Worker reaches a running CAD container that reports another
version (or none, like images built before this), it waits while any build is queued or running or a change
is still in flight, stores every changed file in R2, stops that container (`destroy()` on the instance only,
never the container application), and starts the new image, which restores the files from R2 before CAD
starts. If the files cannot be stored first, it does not stop anything and tries again. Events:
`image-switch-waiting`, `image-switch-deferred`, `image-switch`. Test: `node test/image_switch_test.mjs`.

## Who made a version, and undoing a Bot change

The Worker names the author of every saved version in `x-cadsi-author` (`{kind: person|bot, name}`): a signed-in person by display name,
a Bot by its agent token's label (or its MCP connection's name), never an email. A client-sent header is dropped first
(`src/doc-author.ts`; the CAD server stamps the version in `steve_desktop/doc_author.py` and the history list returns `by`).
`POST /v1/documents/<id>/history/undo` restores the version before a Bot's change as a new revision credited to the person; nothing
is deleted, and later changes on top need `later: N` confirmed. The Worker refuses it outside Edit mode (`x-cadsi-mode: edit`),
and the folder-share role check refuses Reviewers and viewers. Test: `node test/doc_author_test.mjs`.

## Grok test runs and geometry summary (`src/agent-assistant.ts`, 2026-12-06)

- `GET /api/v1/agent/library/documents/<id>/geometry[?revision=N][&detail=0]` (MCP `get_geometry_summary`): any agent token,
  own documents only. Solids, volume, area, bounds, size, face/edge counts by type, features, and (detail) each face and edge
  (type, area/length, center, normal, radius) from the build's geometry.json (container `/__cadsi/geometry/<id>`). Metadata
  only: no mesh, BREP or STEP, so exports_off is unchanged.
- `POST /api/v1/agent/library/documents/<id>/assistant {prompt, conversation_id?}` (MCP `run_grok_test`): CAD SI's Grok runs
  in the Worker (the container has no internet) on one document and returns reply, revision, build result and geometry.
  Needs scope `assistant:test` (agent tokens only; MCP sign-in connections are refused it), a document name starting
  `zz-harness-`, class Internal or Public. 60 runs/hour and one at a time per token; 12 model turns and 8 minutes per
  prompt. Grok's tools (cad_read, cad_build, cad_inspect, cad_api_reference; no cost tool) are this agent API called
  in-process with the same token, so saves are the Bot's. Conversations: R2 `cadsi/assistant-tests/<account>/<token>/`.
- xAI key: Worker secret `XAI_API_KEY_TESTS` (optional var `XAI_MODEL_TESTS`). Unset: 503 `not_configured`.
- Agent tokens page (`/agent-tokens`): "Allow Grok test runs" / "Turn off Grok test runs" on each active token (same
  secret), and a "Grok test runs" box when creating one.
- Tests: `node test/agent_assistant_test.mjs`, `python test/geometry_route_test.py` (needs fastapi).
- A feature that did not apply (status `error`) is listed in the build result and the geometry route as `feature_problems`, so the assistant can say BUILD FAILED. The build itself still succeeds by default (a saved model with a skipped feature still opens); set `strict_features` on the document or `CADSI_STRICT_FEATURES=1` to fail the build. Advice on an ok feature (a cut that removed nothing, a hole off its face) is `feature_warnings`. Box side names are unchanged (`.front` is +X, OCCT's names, not the drawing views); `.x_max` / `.x_min` / `.y_min` / `.y_max` / `.z_max` / `.z_min` are lookup-only aliases. Boxes are centred; cylinders and cones sit on their bottom at the given position.
