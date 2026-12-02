# Context packs

A context pack is a Markdown file that the app adds to Grok's instructions. This folder is where the draft
packs are kept in source control; the app reads them from `<app data>/bots/` (on macOS
`~/Library/Application Support/Steve/bots/`). Nothing here holds secrets, tokens, personal details or cost data.

## Who is the default

**Bot** is the account's main assistant and the default context pack (`bots/bot.md`). It is used when no other
pack is selected, and also whenever the selected pack is missing, malformed or over the size limit. Only if Bot's
own pack is also unusable does Grok run without a pack. The panel says which pack is really in use and why.

## Adding other assistants

In the Assistant panel, the **Bot** drop-down lists Bot and the assistants added so far, then **Add bot…**.
That opens a picker with the other assistants Bot offers that are not added yet (name, version, a one-line
description). **Add** installs that assistant's pack and selects it. **Remove** (shown for every bot except Bot)
asks first, takes the bot out of the list and goes back to Bot. A removed bot can be added again.

## Layout of `bots/`

```
bots/bot.md                 main pack (always offered, cannot be removed)
bots/catalog.json           what Bot offers
bots/available/<id>.md      the offered packs (not loaded until added)
bots/<id>.md                an added bot: an exact copy of its offered pack, loaded like bot.md
bots/removed/<id>.md        a removed bot's file, kept so nothing is ever lost
bots/sources.json           optional: pack id -> https URL for version checks (unchanged)
```

`catalog.json`:

```json
{ "format": 1, "updated": "2026-12-02",
  "bots": [ { "id": "jig-engineer", "name": "Jig Engineer", "description": "One line, 200 characters at most.",
              "pack": "jig-engineer.md", "version": "0.1-draft" } ] }
```

- `id` uses lowercase letters, digits, `-` and `_` (40 characters at most) and must match the `id:` in the pack's front matter. `bot` is never listed.
- `pack` is a plain file name in `available/` (no folders). `name` is 60 characters at most; `version` 40.
- The catalog is limited to 32 KB and 50 entries. A bad entry is skipped (with a note in the picker) and never stops the others; an unreadable catalog just means nothing can be added.
- An offered pack must pass the same rules as any pack: front matter (`id`, `name`, `version`), 32 KB at most, UTF-8 text, https-only `source`. Otherwise it is not offered.

## Who maintains what

Bot writes and maintains `catalog.json`, `available/` and `bot.md`. Writes are atomic (write a temp file, then rename), which the folder watcher handles.
When Bot publishes a newer version of an offered pack, an already-added copy of it is updated to match; it never goes backwards, and a copy that has
been broken by hand is left alone (the app falls back to Bot's pack). Adding a bot that is already added changes nothing.

## What is in this folder

- `bot.md`: the draft (0.1-draft) pack for Bot itself.
- `catalog.json` and `available/`: draft packs (0.1-draft) for Next Gen Pod, 3D Printing Engineer, Jig Engineer, Electrical Engineer and Athena Spring Plate. They are seeds for review: each assistant's own current guidance wins over its draft.
