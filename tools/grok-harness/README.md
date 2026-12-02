# Grok harness (developer tools, not part of the app)

These scripts exercise the Grok provider against real CAD builds. They score the **built
geometry**, never the model's words, and each run works on a throwaway copy of the CAD folder,
so your own documents are never touched.

- `suite.py`: the 48-test vocabulary and edit-regression suite.
  `python suite.py xai list` lists the tests; `python suite.py xai all 1 out.jsonl` runs them once;
  `python suite.py xai <test-id> 3 out.jsonl [model-prefix]` repeats one test.
- `trace_xai.py`: a one-shot, request-by-request trace of the xAI chat path.
- `build_try.py`, `dbg_geo.py`: build code snippets directly (no model) and print a geometry summary.

Run them with the app's virtual environment, from a Mac where **Sign in with xAI** is done in STEVE.
The harness reads the signed-in access token from the app's encrypted vault
(`~/Library/Application Support/Steve/credentials.dpapi`) and never prints it. Taking the token can
refresh it and rotate the stored refresh token, so quit STEVE first; two running processes must not
refresh at the same time. Results are plain JSON lines and contain no tokens.
