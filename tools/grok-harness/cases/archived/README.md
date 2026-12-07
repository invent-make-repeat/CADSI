# Archived cases (retired 2026-12-07)

The owner narrowed active Grok regression to the `replica_*` cases. Every other Grok case that was active
(plate edits, feature vocabulary, the remaining tutorial `tut_*` and STEP-edit `step_fc_*` cases, and the
reply-style case `edit_reply_brief`) was moved here unchanged. The offline `/docs` cases (`docs_*`) stayed active.

Nothing in this folder is loaded by the registry, `suite.py`, `run.py`, or `studio_runner.py`.
`test_registry.py` still checks that these files load and are valid, so a case can be moved back to `cases/`
with `git mv` when it is wanted again.
