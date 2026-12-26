# Pre-release checklist

Tick each box under the section for its stage. [SKILL.md](SKILL.md) holds the
commands and recovery steps; this file is the consolidated release gate.

## Scope and evidence

- [ ] Before the version bump, the committed range from the previous tag to
      `HEAD` changes the CLI: use `prev=$(git describe --tags --abbrev=0 HEAD)`
      (when no tag exists, use
      `4b825dc642cb6eb9a060e54bf8d69288fbee4904` as the base) and
      `git diff --name-only "$prev" HEAD`; at least one path under `src/`, `bin/`,
      `assets/`, `scripts/`, `package.json` or `bun.lock`. A docs- or test-only
      range spends a version for nothing; do not tag it.
- [ ] After staging the version bump, `git diff --cached --name-only` lists
      exactly `package.json`, `tests/packaging.test.ts`, `README.md` and
      `README.en.md`, and `git diff --cached -U0` touches only their version
      lines; no other session's file is staged or carried into the commit.
- [ ] The gate runs on the tagged tree: before the gate, `git status --short`
      shows only the four version files as modified or staged and no other
      modified tracked file; after the release PR is merged, `git status
      --short` reports no modified tracked file (untracked files stay unstaged
      and out of the release commit).
- [ ] Real-daemon proof for user-visible changes: run `bun install -g --force .`
      and `openx restart` outside the write sandbox; restart exits 0, the URL
      printed by `openx url <id>` (id from `openx ls`) before restart still
      answers 200 with `curl` and its token (entries whose files disappeared
      answer 404; that is expected), and the changed behaviour was checked with a
      real CLI (TTY and pipe as applicable, plus `TERM=dumb`/`NO_COLOR` when
      output formatting changes), a real browser, or `curl` depending on the
      change.
- [ ] UI changes: back up `~/.openx/config.toml` (note whether it existed); then
      for each `theme` value `light`, `dark` and `auto`, write the config and
      run `openx restart` outside the write sandbox, and assert a served
      generated page's root `data-theme` equals the configured value and that
      computed `color-scheme` and a representative background colour match the
      expected palette (for `auto`, toggle the system appearance and confirm the
      palette and `color-scheme` follow while `data-theme` stays `auto`);
      restore the original file or delete it, then run `openx restart` outside
      the write sandbox again. Also check a 390px viewport has no horizontal
      overflow and there are no console errors or warnings.
- [ ] If the range touches `src/stream-script.ts` or the `/__events` route in
      `src/daemon.ts`, all ten checks in `docs/manual-checklist.md` were run
      (item 8 is the scripted `bun test tests/stream-probe.test.ts`) and their
      outcomes recorded in the ledger.
- [ ] Edge-case ledger: record in the release commit message body (not in the
      tag message or changelog) `change -> case -> evidence (test name, or command
      + observed result)`. Map the categories: CLI output covers TTY and pipe
      (and `TERM=dumb`/`NO_COLOR` when formatting changes); links/daemon cover
      expired, revoked/closed, restart and concurrent access; config/state cover
      missing, malformed/invalid and stale/foreign-format files; pages cover
      failed, empty and missing content; watcher/gitignore cover ignored,
      negated, deleted and renamed files; upgrade covers channel detection,
      up-to-date and offline failure; stream covers all ten checks in
      `docs/manual-checklist.md` (including visibility, unreachable timeouts,
      expired/closed, poll fallback and the four-stream cap). Omit categories the
      change does not touch.
- [ ] Docs and examples match the shipped behaviour: README.md, README.en.md
      (including their configuration sections), docs/spec.md,
      docs/manual-checklist.md and `--help` agree; every changed example command
      was run.
- [ ] Changelog coverage is complete in `/tmp/openx-changelog.md` (written
      after `rm -f`, so no line is left from the previous release; first line
      `openx X.Y.Z`, blank line, then a non-empty body) and written with
      `changelog-writing`: bilingual, Chinese first under `## 中文` and English
      directly after under `## English`, the English block mirroring the
      Chinese one line for line; each commit in the range is either represented
      by a user-visible line or deliberately left out as internal; breaking
      changes lead, then features, then fixes, in both blocks; phrased as
      user-visible outcomes, not commit titles; no install instructions or
      internal-only entries.
- [ ] Version `X.Y.Z` is unused: `git ls-remote --tags origin "refs/tags/vX.Y.Z"`
      prints nothing; `gh release view vX.Y.Z` and
      `npm view @whinc/openx@X.Y.Z version` fail with not found.

## Gate

- [ ] The full local gate in [SKILL.md](SKILL.md) step 3 passed in one run with
      Bun 1.5.0 (`bun --version`) and its throwaway `HOME`: frozen install,
      vendored-assets check, `install.sh` syntax, typecheck, unit tests and e2e.
      Artifact builds and publishing run only in CI; nothing was compiled or
      published locally. `ci.yml` is the single full suite (typecheck, unit,
      e2e, package, channels) and the tag trusts its green run on `main`.
- [ ] The release commit was made without `--no-verify`, letting the global
      pre-commit hook pass (it rejects internal domains and identity leaks);
      `git log -1 --format='%an <%ae>%n%cn <%ce>' HEAD` shows the public identity.

## Tag and push

- [ ] The release branch `release/vX.Y.Z` was opened as a PR to `main`, the
      required `verify` check passed, and it was squash merged with subject
      `chore(release): X.Y.Z` and the edge-case ledger as the merge body.
- [ ] After the release PR is merged, `git show --name-only --format= HEAD`
      lists only `package.json`, `tests/packaging.test.ts`, `README.md` and
      `README.en.md`, `main` equals `origin/main`, and `git status --short`
      reports no modified tracked file (untracked files stay out).
- [ ] `git cat-file -t vX.Y.Z` reports `tag`; `git tag -l --format='%(contents)'
      vX.Y.Z | git stripspace` equals `git stripspace < /tmp/openx-changelog.md`,
      with its `#` headings intact.
- [ ] The `ci` run for the release commit on `main` (`git rev-parse HEAD`)
      completed `success` before the tag was created
      (`gh run list --workflow=ci.yml --event push --branch main --commit "$(git rev-parse HEAD)" --status success`
      lists a run).
- [ ] Before pushing the tag,
      `test "v$(bun -p "require('./package.json').version")" = vX.Y.Z` passes,
      and `git rev-parse 'vX.Y.Z^{commit}'` equals `git rev-parse HEAD`.
- [ ] After pushing the tag, `git rev-parse 'vX.Y.Z^{commit}'` equals
      `git rev-parse origin/main` and `git ls-remote --tags origin "refs/tags/vX.Y.Z"`
      prints the tag.
- [ ] If the tag must be moved, Known states allow it only when neither a Release
      nor an npm publication for `X.Y.Z` exists, no run is in flight, and `ci`
      on the fixed `main` commit passed; a build failure is rerun, not moved, and
      a published npm version never moves and a published Release body is never
      edited.

## After the tag

- [ ] The watched run's `headBranch` equals `vX.Y.Z` and its conclusion is
      `success`. Normal path: `publish` is `success`. If `version`, `gate`,
      `build` and `publish` are `skipped`, `changes` found no CLI change: treat
      this as a failed release and follow Known states. Read `publish`'s
      `Publish to npm` step separately: `success`, or `skipped` only when
      `gh secret list` shows no `NPM_TOKEN`.
- [ ] `gh release view vX.Y.Z --json assets --jq '.assets | length'` is 10 and
      the names are the 4 binaries, 4 `.gz`, `SHA256SUMS` and `install.sh`.
      Download the Release `install.sh`, install with `OPENX_VERSION=X.Y.Z` into
      a temporary `OPENX_INSTALL_DIR`, and assert the first `--version` line is
      `X.Y.Z`; the Release body equals the tag message (`%(contents)`).
- [ ] The Homebrew tap names `vX.Y.Z`: `publish` pushes `Formula/openx.rb` to
      `whinc/homebrew-tap` with a deploy key when `HOMEBREW_TAP_DEPLOY_KEY` is set; if
      `gh secret list` lacks it, dispatch `gh workflow run update.yml -R whinc/homebrew-tap` by
      hand. Then
      `gh api repos/whinc/homebrew-tap/contents/Formula/openx.rb --jq .content | base64 -d`
      shows the four `download/vX.Y.Z/` URLs and four sha256 values listed in the release's
      `SHA256SUMS` for the `.gz` assets.
- [ ] When npm published, the `Publish to npm` log does not show
      `@whinc/openx@X.Y.Z is already published; skipping` and shows the npm
      publish output (for example `+ @whinc/openx@X.Y.Z`); then
      `npm view @whinc/openx@X.Y.Z version` answers `X.Y.Z`.
- [ ] Observe the current host (chip, OS major version, `bun --version`); stop
      if it is not the machine class in the previous Release log row and the
      `## This machine` block. Then copy the previous row's `Machine` cell into
      `docs/performance.md`, fill the four median cells (Binary warm/cold, npm
      warm/cold) from `sh tests/bench.sh --all > /tmp/openx-bench.txt || exit 1`,
      open a PR with the row commit, merge it after `verify` passes, and confirm
      the commit is on `origin/main`; the Release body still holds only the
      changelog.
- [ ] If this machine tested the release from the working tree, switch the local
      global install off the snapshot to the released channel with
      `bun install -g --force github:whinc/openx#vX.Y.Z` outside the write
      sandbox; `openx --version` first line is `X.Y.Z`; capture
      `url=$(openx url <id>)` (id from `openx ls`) before running
      `openx restart` outside the write sandbox, restart exits 0, and `curl` that
      saved URL answers 200.
