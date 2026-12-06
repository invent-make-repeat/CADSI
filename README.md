# CAD SI

> **CAD SI** (Computer Aided Design Super Intelligence) is an independent public fork of upstream STEVE, published as [invent-make-repeat/CADSI](https://github.com/invent-make-repeat/CADSI).
> It starts from the public [stevecad/steve](https://github.com/stevecad/steve) tree. It is not stevecad/steve, not an official STEVE release, and not affiliated with the trademark owner.
> The hosted app at cadsi.studio is CAD SI, not upstream STEVE.
> The STEVE name and logo remain trademarks of their owner.
>
> This tree is public `main` plus the changes below. It is not a clean upstream
> contribution. Do not open these changes as a pull request against the upstream STEVE repository
> unless they have been split out on purpose.

Local desktop CAD with the Studio-compatible modeling runtime, a PySide6 desktop
host, and an assistant powered by Pydantic AI. CAD builds run on this machine.

This is pre-release software. Known coverage limits remain documented; not every
CAD operation is certified. See `CONTRIBUTING.md` to set up a development environment.


## Hosted CAD SI (cadsi.studio)

The hosted app at cadsi.studio is the CAD SI web app plus a CAD server, run by the Cloudflare Worker in [`studio-worker/`](studio-worker/README.md). You sign in with your email and a one-time code (no passwords, no Cloudflare Access); only allowed email domains can sign in. Your work is saved on the server, and you open and edit it in the browser.

- **Libraries.** Ordinary folders marked **Use as library** hold Parts, Designs and docs. Link a library part or design into an open design at a specific revision. A linked instance is read-only; edit it at its origin. The **Agent library** folder holds what your Bot writes.
- **Sharing and Review mode.** Share a folder by email as Editor or Reviewer. A Reviewer is always in Review mode, and owners and Editors can switch between **Review** and **Edit**. Review mode is read-only for the model (Inspector, source and history can be read, nothing can be changed), except that Reviewers can add, reply to and resolve comments. The Inspector has collapsible sections, and the design has a Timeline. Section views fill each part's cut with its own display color, with a high-contrast neutral outline.
- **Comments.** Pin comments to faces, edges and components in the app. Reviewers can comment too. A Bot can read and answer them over MCP (`list_comments`, `add_comment`, `resolve_comment`); it never deletes a person's comment.
- **Private costs (stage 1).** Costs are entered per document, only by people with access (the Confidential Owner, or someone the owner granted). Each library has one **Confidential Owner** and one currency, chosen once by the owner in a guided picker before any price can be entered. The owner can grant a document's cost access to specific people, and every grant, revoke, currency choice and change to or from Public goes in an audit trail (no amounts). Costs are private: never exported, never on drawings, never in revisions, and not in model or document data. Making a document **Public** shows a warning first and needs confirmation. Bots can use cost tools only with the optional `costs:read` / `costs:write` scopes.
- **Exports are turned off** for now: the hosted app does not hand model data (STEP, meshes, drawings, archives, share links) off the server, and Bots cannot download files. Viewing and editing stay.

### Connect a Bot (MCP and agent tokens)

Add `https://cadsi.studio/mcp` as a connector (MCP over OAuth, with sign-in to CAD SI), or use an agent token as a bearer token. The MCP server has 37 tools for your own library: list, read and write documents, source, docs and materials, pins and metadata, classification, comments, and (with the cost scopes) costs and access audit. The default scope is `libraries:write`; `costs:read` and `costs:write` are off by default and are turned on per token or connection in Settings → Agent tokens (account menu, or `/agent-tokens` after you sign in). Existing tokens keep working without cost access. The secret is shown once. An agent can't export data, delete page docs, empty Trash or set a Confidential Owner.

You can also call `/api/v1/agent` directly with an `Authorization: Bearer` token.

Self-hosting the Worker: see [`studio-worker/README.md`](studio-worker/README.md) (config template, secrets, build and tests).

### Agent library files

Files an agent uploads to that library are stored there, and only `.step` or `.stp` files become CAD documents (CAD SI generates the part or design code from the solids). Bots can also write Part and Design source directly over MCP (`create_document`, `update_document_source`, `absorb_source_folder`). One solid becomes a part. Several solids become a design (an assembly) with one component per solid. Those documents appear in the **Agent library** folder after you use File, Open, or Libraries.

**File → Open** is where you open and edit a document. **File → Libraries** lists library folders (ordinary folders marked **Use as library**, including Agent library) and is how you link a library part or design into an open design, at a specific revision. A later agent upload of an unedited document becomes a new revision. If you have edited the document, the replacement waits until you choose **File → Take agent update**; your edit stays in Versions. A design that linked a revision stays on that pinned revision.

## What this fork adds

### Sign in with xAI (Grok)
- Grok sits beside the existing ChatGPT subscription sign-in.
- The only credential is **Sign in with xAI** (Settings, then CAD SI, then xAI (Grok)). There is no API-key option. An xAI API key saved by an older build is ignored and removed on the next sign-in or sign-out.
- Sign-in tokens are stored only in the encrypted vault. They are never shown or logged.
- After a CAD edit, Grok’s chat reply stays to one or two short sentences, with no revision ids or document data.
- Context packs can be added to the assistant panel from a catalog.
- Developer tools: a Grok CAD-edit regression harness and a durable regression registry, including a socket-screw-in-counterbore case.

### Docs in the app
- The project’s `/docs` tree shows in the browser, and its pages render inside CAD SI.
- The Inspector shows a Docs section for the selected feature, body, or component.
- Docs IDs are more relaxed. There is a record node type with metadata, tags, and classification.

### Classification
- Classes are public, internal, and confidential. If a class is missing, access is denied.
- Build, share, export, and Grok all go through this check. Cost data is refused.
- Models that already existed are treated as public. A new model gets your default class silently, so nothing asks each time: Settings > Classification (Internal unless you change it; Confidential is the other choice, and Public is never a default). The right panel's Classification section shows the class of the open model and changes it in place; Review mode, a team viewer and a past-version preview see it read only, and a linked instance shows its origin's class read only. Making a model Public asks first, and warns again if it holds confidential data. A saved model with no class yet is not asked about: it shows as Unclassified (treated as confidential) with a one-click "Use the default" button.

### Share a read-only snapshot
- Share, or File > Share, publishes a read-only snapshot of one design to Cloudflare Pages. Each design gets its own stable link.
- Setup is a Cloudflare Pages token pasted into Settings, under Cloud Storage / Server. The token is stored in the encrypted vault and is never shown again. Share points you to that page when Cloudflare is not set up.
- Comments are not included in the published snapshot.
- Missing 3D outputs are rebuilt at publish time. Error messages do not include file paths.
- The Share dialog has Copy only. There is no Open button.

### Published review viewer
The published 3D and docs pages follow the CAD SI app's look. They are review only, so they don’t show edit features that don’t exist there.
- Docs stay in the same tab. There is no separate Docs button in the top bar, because docs are in the browser tree and the inspector.
- Download STEP looks like the app’s Export button.
- Full Screen and Restore sit in the top bar, immediately left of STEP, and Esc leaves full screen.
- Dragging a side panel's inner edge past its minimum width snaps it closed, the same as Hide panel, and leaves the rail. The Browser still has Collapse all. The published Browser and Inspector have the same Hide (and Collapse all on the tree); a slim rail brings a hidden panel back.
- The model edit toolbar (Sketch / Create) is hidden in the app’s docs view and comes back with Back to model. The published page has no modeling tools. Its view toolbar floats at the bottom centre in the app’s order (Fit all, Standard views, display, measure, capture), and each published docs page has a Back to model link. The published page has no ribbon, ViewCube or timeline; those are not rebuilt.
- Section cuts draw the app’s plane outline, arrow, and hatched cap. Review has X/Y/Z sliders and Flip, and dragging the plane or its arrow moves the cut the same as the slider.
- A Y section cut with Flip unchecked keeps the back of the part (+Y), so the cap faces a Front or isometric viewer. Checking Flip keeps the front. X and Z still remove the half toward the camera.

## Not in this tree
- Later docs-index, backlinks, and connector work from the private roadmap is not built.
- Several app UI follow-ups are queued and not started: smoother document switching.

## Repository layout

- `src/steve_desktop/`: desktop host, assistant, CAD services, and integrations.
- `cad-web/`: CAD interface and browser assets.
- `studio-worker/`: the Cloudflare Worker and container behind hosted CAD SI (cadsi.studio): sign-in, libraries, MCP, comments, private costs.
- `tests/`: automated tests; mock MCP server lives in `tests/fixtures/`.
- `checks/`: interactive integration checks.
- `packaging/`: frozen-app entry point, PyInstaller spec, and updater helper.
- `tools/`: developer build tools.
- `assets/`, `pdf-fonts/`, `bundled-skills/`: shipped application resources.
- `vendor/`, `THIRD-PARTY-LICENSES/`: upstream runtime and its notices.
- `docs/`: release notes, operating notes, provenance, and update setup.

`steve_desktop` is the application package. The vendored `steve` package is the
Studio-compatible CAD modeling API; the distinct names prevent import collisions.
Source development uses an editable install; distribution uses the desktop build,
which bundles the frontend, CAD runtime, and resources. A Python wheel alone is
not a complete desktop distribution. Generated caches and build output are ignored.

Windows installer build and release limitations: [docs/INSTALLER.md](docs/INSTALLER.md).
Signed updates from https://dl.cadsi.studio and how a release is produced:
[docs/UPDATE-FEED.txt](docs/UPDATE-FEED.txt).

Linux x64 AppImage/tarball builds, dependencies and verification:
[docs/LINUX.md](docs/LINUX.md). Linux uses the shared PyInstaller spec and a pinned
Linux build environment. Running from source on Apple Silicon:
[docs/MACOS.md](docs/MACOS.md). macOS packaging remains future work.

Studio connection and projects
------------------------------
The desktop app can optionally connect to official STEVE Studio (a separate product from hosted CAD SI at cadsi.studio).
Use the top-right account menu to sign in to or disconnect from STEVE Studio.
Open File > Open > STEVE Studio to browse workspaces, download CAD projects,
open local copies and manage sync. Disconnecting leaves downloaded CAD files on
this machine. That connection is optional; local CAD remains available offline.
Hosted CAD SI at cadsi.studio uses its own email-code sign-in, not this Studio connection.

The account menu displays the consenting Studio user's name, verified email and
HTTPS picture when provided; the stable account ID is the fallback. Sign-in asks
for Studio's published `profile` permission alongside read-only project access.
Existing sessions need one normal **Reconnect to STEVE Studio** to consent to the
new permission. No client registration or copied credentials are required. Profile
metadata is encrypted locally, refreshed with the workspace response, and cleared
on disconnect, account changes or a token scope reduction.

Report a bug / Request a feature (the Feedback menu) send the report to STEVE
Studio with the same sign-in; reports are stored only by Studio. Sending needs
Studio's `feedback:write` permission, which sign-in now requests; an older
sign-in is asked to sign in again from the report dialog. Before sending, the
dialog shows exactly what goes with the text: app version, OS, the app's local
log with home-folder paths, the user name, emails and tokens removed (it can be
left out), and a screenshot only when one is attached. See
`docs/STUDIO-INTEGRATION.md`.

The isolated navigation acceptance check uses the built frontend, a temporary
local CAD server and mocked Studio HTTP responses. Install `playwright` in a
**development** Python environment and have Microsoft Edge installed, then run
`PYTHONPATH=src python checks/check_studio_navigation.py --output <evidence-dir>`
(on PowerShell set `$env:PYTHONPATH='src'` first). Real OAuth is blocked in this
check; it does not use the installed application or account credentials.

## License

CAD SI is licensed under the Apache License 2.0; see [LICENSE](LICENSE) and
[NOTICE](NOTICE). Third-party components keep their own licenses, listed in
[THIRD-PARTY-LICENSES](THIRD-PARTY-LICENSES) and beside vendored code in `vendor/`.

## Trademarks

The STEVE name and logo are trademarks of 10-X-eng and are not licensed under the
Apache License 2.0. Forks and redistributions of modified versions must use a
different name and logo.
