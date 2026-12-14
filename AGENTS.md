## Agent skills

### Issue tracker

Issues for this repo live as GitHub issues on `whinc/openx`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical triage roles; label strings equal their names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### UI

Every page is built on ui-sdk (`@ui-sdk/core`, `@ui-sdk/react`): use its parts for behavior instead of hand-written roles, keys or focus handling. Before writing UI, follow the `ui-sdk` skill in `.agents/skills/ui-sdk` and read `node_modules/@ui-sdk/react/docs/llms.txt`; to build a component ui-sdk does not ship, search `docs/core.md` by heading.

Exception: a complex file tree stays on `@pierre/trees` (the directory page's left tree). ui-sdk has no virtualized lazy-loading tree for that job.

How it looks follows `DESIGN.md` (the Vercel brand guidelines): Geist type, monochrome palette, one 4px rhythm, radius 6 for controls and 8 for surfaces.
