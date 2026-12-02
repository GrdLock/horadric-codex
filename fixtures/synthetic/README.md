# Synthetic fixtures

Invented files that copy the *shape* of d4data exports (field names, nesting, reference objects) with made-up
names and values, so tests and CI run without any game data.

Rules (enforced by `scripts/guard.ps1`):

- Every JSON file here must contain `"__synthetic__": true`.
- Names and values are invented. Never copy a real file and edit it.
- Layout mirrors an export without the `json/` folder: `fixtures/synthetic/<build>/base/meta/<Group>/<Name>.<ext>.json`.

Tests that need real files use the git-ignored `fixtures/local/` folder instead, filled on your machine by a
script (milestone M1).
