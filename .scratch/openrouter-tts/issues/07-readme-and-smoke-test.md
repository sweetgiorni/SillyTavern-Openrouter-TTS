# 07: README and manual smoke checklist

**What to build:** Documentation that lets a user install, configure and troubleshoot the extension, plus a manual smoke run in the SillyTavern dev install that covers the untested provider glue.

**Blocked by:** 02, 03, 04, 05, 06.

**Status:** in-progress (smoke checklist and free-model format results pending)

- [x] The README covers installation (URL and manual copy), setup, the plaintext key warning, per-character pricing, the format dropdown (support varies by model; a 400 means unsupported), PCM sample rate, provider options examples, troubleshooting, and the no-affiliation note. MIT license.
- [x] The manifest has its final homepage URL and `auto_update: true`.
- [ ] Smoke checklist, run in the local SillyTavern dev install:
  - install
  - select the provider
  - load the models
  - switch model
  - play each format on a `:free` model, including PCM
  - pick a rejected format → toast
  - preview
  - narrate a message
  - bad key → toast
  - invalid provider JSON → inline error
- [ ] Results of the manual format check on the two `:free` models are recorded in the README's notes.

**Implementation note:** the smoke checklist and a table of free-model format results are in the README's "Development" section. Each table cell starts as ➖ (not checked). Tick the checklist and fill in the table after a manual run.
