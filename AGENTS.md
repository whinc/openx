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

How it looks follows `DESIGN.md` (GitHub product UI observed on `github.com/whinc/openx`): Mona Sans VF named first with GitHub's system UI fallback, Primer light/dark canvas and border palette (`#ffffff` / `#0d1117`, `#1f2328` / `#f0f6fc`, `#d1d9e0` / `#3d444d`), blue links and focus rings, green primary buttons, GitHub Markdown hierarchy, one 4px rhythm, radius 6 for controls and 12 for overlays.

### Development flow

`main` is protected: every change lands through a pull request whose `verify` check passes, and direct pushes are rejected, including for maintainers. Work on a branch, push it, open a PR, wait for `verify`, then stop and give the maintainer the PR link and verification result; merge only after they confirm. Only the release PR described in `.agents/skills/release/SKILL.md` is squash merged without asking. Give PR titles a conventional prefix (`feat:`, `fix:`, `docs:`, ...).

| Rule | Enforced by |
| --- | --- |
| Never merge a feature or fix PR without the maintainer's confirmation | This rule; `gh pr merge` calls the GitHub API, so no repo check or git hook can block it |

### Release

Releases are cut periodically from `main` following `.agents/skills/release/SKILL.md` and its `checklist.md`; the release commit goes through a release PR too. A weekly `release-check` workflow opens a `release` issue while `main` has unreleased CLI changes. Project-level skills are not listed automatically when the session runs from another repo, so read them at that path.

### Verification

User-visible changes are verified in a real browser against the real local daemon. See `docs/agents/verify.md`.

## Preferences

A preference that affects the server-painted page mirrors the client choice in a cookie keyed by the same name as its localStorage key, and server and client share one default constant (`DEFAULT_TREE_FILTERS` in `src/tree-prefs.ts`, `DEFAULT_CONFIG` in `src/config.ts`). When changing a default, update that constant and check `?? true` / `?? false` fallbacks across `src/`.

## Bun

Default to Bun instead of Node.js:

- `bun <file>` over `node <file>` / `ts-node <file>`; `bun test` over jest/vitest; `bun check` over `tsc --noEmit`; `bun build` over webpack/esbuild; `bun install` / `bun run <script>` over npm/yarn/pnpm; `bunx <package>` over `npx`.
- Bun loads `.env` itself, so no dotenv.

Built-ins over packages: `Bun.serve()` (WebSockets, HTTPS, routes) over express; `bun:sqlite` over better-sqlite3; `Bun.redis` over ioredis; `Bun.sql` over pg/postgres.js; `WebSocket` over ws; `Bun.file` over `node:fs` readFile/writeFile; `Bun.$` over execa.

### Testing and type checking

`bun test` runs tests. `bun check` type checks the project: it reads `tsconfig.json` and reports the same errors as `tsc`; `bun check src/index.ts` checks one file and what it imports. `bun --check src/index.ts`, `bun test --check` and `bun build --check` type check first and do nothing else on error.

### Frontend

Use HTML imports with `Bun.serve()`, not vite. HTML files can import `.tsx`, `.jsx`, `.js` directly (bundler transpiles/bundles them) and `<link>` tags can point to stylesheets (CSS bundler bundles them). React, CSS and Tailwind work out of the box. Dev server: `bun --hot ./index.ts`.

Bun API docs live in `node_modules/bun-types/docs/**.mdx`.
