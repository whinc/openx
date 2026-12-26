---
name: release
description: Cut an openx release — bump the version strings, pass the same checks CI runs, write the changelog into the annotated tag, watch the pipeline, prove the tagged installer works.
disable-model-invocation: true
---

# Release

One tag is one release, provided it moves something the CLI is built from; Known states covers
the other case. `.github/workflows/ci.yml` is the single full verification suite and runs on
every pull request and push to `main`, so the release commit lands through a release PR and
the tag is only cut after `ci` passes on the merged `main` commit. The tag starts
`.github/workflows/release.yml`, whose jobs run `changes` → `version` → `gate` → `build` →
`publish`: `gate` checks the tag names the `package.json` version, sits on `main` and its
commit passed `ci`; then four compiled binaries, `SHA256SUMS`, `install.sh`, and an npm
publish when the repository holds an `NPM_TOKEN` secret.

Run every command from the repository root, with Bun 1.5.0 (the version CI pins), `npm`,
`git`, `gh` (authenticated) and `curl` on `PATH`. Step 3 installs the dev dependencies.

This machine bumps the version, writes the bilingual changelog, opens and merges the
release PR and pushes the tag; the workflow does the rest. Do not compile release artifacts or
publish a Release locally — CI builds the four binaries and creates the Release from the
pushed tag. After creating the Release, `publish` clones the Homebrew tap (`whinc/homebrew-tap`), runs its
`scripts/update.sh` and pushes the regenerated `Formula/openx.rb` with a deploy key; when the
`HOMEBREW_TAP_DEPLOY_KEY` secret is absent the step is skipped, and
`gh workflow run update.yml -R whinc/homebrew-tap` bumps it by hand.

Before tagging, tick every item in [checklist.md](checklist.md); each line states what must
be true and what you can observe.

## 1. Choose the version

Semver `X.Y.Z`: a feature ships the minor, a fix the patch. The placeholder stands for the
version you picked — substitute it in every command below. A version that already left this
machine — on npm or on the Releases page — is never reused; a bad publish gets the next patch.

**Done when** all three answer empty or not found:

```sh
git ls-remote --tags origin "refs/tags/vX.Y.Z"
gh release view vX.Y.Z
npm view @whinc/openx@X.Y.Z version
```

## 2. Write it into the four files that carry it

- `package.json`: the `version` field.
- `tests/packaging.test.ts`: the test name and the `toBe` assertion under it.
- `README.md`: the `github:whinc/openx#vX.Y.Z` install pin.
- `README.en.md`: the `github:whinc/openx#vX.Y.Z` install pin.

**Done when** `git diff HEAD -U0` touches only those four files and only their version
lines — `HEAD`, not the index, so an earlier `git add` cannot make the check pass by default.

## 3. Pass the gate

The gate mirrors what CI can check before the tag exists. A check it skips fails after the tag
is public, where the only repair is moving a tag that may already have shipped. It runs with a
throwaway `HOME` so the machine's `~/.openx/config.toml` and state neither change locale
assertions nor get touched; `BUN_INSTALL_CACHE_DIR` keeps pointing at the real cache.

```sh
set -eu
real_home=$HOME
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
export HOME="$home"
export BUN_INSTALL_CACHE_DIR="${BUN_INSTALL_CACHE_DIR:-${BUN_INSTALL:-$real_home/.bun}/install/cache}"
log=/tmp/openx-gate.log
: > "$log"
set +e
(
  set -eu
  bun install --frozen-lockfile
  bun scripts/vendor-assets.ts --check
  sh -n scripts/install.sh
  bun run typecheck
  bun test
  sh tests/e2e.sh
) >> "$log" 2>&1
code=$?
set -e
if [ "$code" -ne 0 ]; then
  printf 'gate failed (exit %s); last lines of %s:\n' "$code" "$log" >&2
  tail -n 120 "$log" >&2
  exit "$code"
fi
echo GATE_OK
```

The gate stays source-level: `test:package` and `test:channels` compile artifacts and run
only in `ci.yml` on `main`, before a tag is cut; the release `gate` job trusts that green run
instead of repeating e2e, packaging and channels. Do not compile binaries locally; fix a red
`ci` run on `main` and wait for it to pass again, and keep the matrix runners valid when
changing the workflow.

`gate` also checks that the tag names the version in `package.json` and that its commit is on
`main`; those cannot run before the tag exists, so step 5 runs them first. `main` protection
requires the `verify` check on the release PR and on every push to `main`; step 5 waits for
both.

**Done when** every command exits 0.

## 4. Write the bilingual changelog

The release body is the tag message: `publish` reads it off the annotated tag and writes no
notes of its own, so this text is what the Releases page shows and what `git tag -n` prints.
Write it with the `changelog-writing` skill; this step fixes only the inputs and the shape.

The changes are the range `changes` will diff, the previous tag to the commit being tagged:

```sh
set -eu
prev=$(git describe --tags --abbrev=0 HEAD)
git log --no-merges --format='%h %s' "$prev..HEAD"
git diff --stat "$prev" HEAD
rm -f /tmp/openx-changelog.md
```

Shape, in the fresh `/tmp/openx-changelog.md`:

- First line `openx X.Y.Z`, blank line, then the changelog in two language blocks.
- Chinese first under `## 中文`, then English directly after under `## English`; the
  English block mirrors the Chinese one line for line.
- Within each block: breaking changes first and named as such (`### 破坏性变更` /
  `### Breaking changes`); then features (`### 新增` / `### Added`); then fixes
  (`### 修复` / `### Fixed`).
- One line per change the user can see, in terms of what they get now, not the commit title.
- Leave out refactors, tests, docs and dependency bumps: the body answers "does this release
  cost me work?", and README carries the install instructions.

```md
openx X.Y.Z

## 中文

### 新增

- ...

## English

### Added

- ...
```

**Done when** the file's first line is `openx X.Y.Z`, its body (the part after the version
line) is non-empty, and every commit in the range is either represented or deliberately left
out.

## 5. Open the release PR, wait for ci, then tag

```sh
set -eu
git fetch origin
git switch -c release/vX.Y.Z origin/main
test "$(head -n 1 /tmp/openx-changelog.md)" = "openx X.Y.Z"
test -n "$(tail -n +2 /tmp/openx-changelog.md | tr -d '[:space:]')"
cat > /tmp/openx-ledger.txt <<'EOF'
<release evidence ledger>
EOF
test -s /tmp/openx-ledger.txt
{
  printf 'chore(release): X.Y.Z\n\n'
  cat /tmp/openx-ledger.txt
} > /tmp/openx-release-msg.txt
git add package.json tests/packaging.test.ts README.md README.en.md
git commit -F /tmp/openx-release-msg.txt
git push -u origin release/vX.Y.Z
gh pr create --base main --head release/vX.Y.Z \
  --title "chore(release): X.Y.Z" --body-file /tmp/openx-ledger.txt
pr=$(gh pr view release/vX.Y.Z --json number --jq .number)
n=0
while :; do
  buckets=$(gh pr checks "$pr" --required --json bucket --jq '.[].bucket' 2>/dev/null || true)
  case $buckets in
    pass) break ;;
    *fail*|*cancel*|*error*)
      gh pr checks "$pr" >&2
      exit 1 ;;
  esac
  n=$((n + 1))
  [ "$n" -lt 60 ] || { echo "verify on PR #$pr did not finish" >&2; exit 1; }
  sleep 10
done
gh pr merge "$pr" --squash --subject "chore(release): X.Y.Z" --body-file /tmp/openx-ledger.txt
git switch main
git pull --ff-only origin main
sha=$(git rev-parse HEAD)
n=0
while :; do
  run=$(gh run list --workflow=ci.yml --event push --branch main --commit "$sha" \
    --json status,conclusion --jq '.[0] // {} | "\(.status // "") \(.conclusion // "")"')
  case $run in
    "completed success") break ;;
    "completed "*)
      echo "ci on $sha ended: $run" >&2
      gh run list --workflow=ci.yml --commit "$sha" >&2
      exit 1 ;;
  esac
  n=$((n + 1))
  [ "$n" -lt 60 ] || { echo "ci on $sha did not finish" >&2; exit 1; }
  sleep 10
done
git tag -a vX.Y.Z --cleanup=whitespace -F /tmp/openx-changelog.md
test "v$(bun -p "require('./package.json').version")" = vX.Y.Z
git push origin refs/tags/vX.Y.Z
test "$(git rev-parse 'vX.Y.Z^{commit}')" = "$(git rev-parse origin/main)"
```

`-F` carries the changelog into the tag message, which is the release body; a `-m` tag
ships a one-line body and `publish` refuses it. `--cleanup=whitespace` is not optional: the
default cleanup drops lines starting with `#`, which is every Markdown heading in the file.
The two `/tmp/openx-changelog.md` assertions run before anything is committed or tagged: a
write that failed against the previous release's leftover file leaves that older text in
place, and the stale body only surfaces once the release is public.

`main` is protected, so the release commit lands through a PR like any other change: push
`release/vX.Y.Z`, wait for the required `verify` check to pass, then squash merge with the
ledger as the commit body. The first loop waits up to ten minutes for that check and exits 1
on a failure; if `gh pr merge` refuses because the branch fell behind `main`, run
`gh pr update-branch "$pr"`, wait for `verify` again, and retry the merge. After the merge,
`git pull --ff-only` moves the checkout to the squash commit; the second loop waits up to ten
minutes for the `ci` run on that exact `main` commit to succeed and exits 1 on a failure, so
a tag is never cut on a red commit; `gate` re-checks that same run from the tag side. The
last `test` pins the tag to what `origin/main` holds after the merge and tag push. `set -e`
stops at the first failure, so a rejected merge or push never reaches the tag.

The explicit paths keep the release commit to the version bump; `git commit -a` would also
carry any other modified tracked file into the release. `/tmp/openx-ledger.txt` carries the
release's edge-case ledger from [checklist.md](checklist.md) into both the release commit
message and the squash merge body; it stays out of the tag message and changelog.

**Done when** the release PR is merged, `git status --short` reports no modified tracked
file, `main` matches `origin/main`, and `git ls-remote --tags origin "refs/tags/vX.Y.Z"`
prints the tag.

## 6. Watch the run

```sh
set -eu
id=
n=0
until [ -n "$id" ] || [ "$n" -ge 30 ]; do
  id=$(gh run list --workflow=release.yml --limit 10 --json databaseId,headBranch \
    --jq '.[] | select(.headBranch == "vX.Y.Z") | .databaseId' | head -1)
  [ -n "$id" ] || { sleep 10; n=$((n + 1)); }
done
test -n "$id"
gh run watch "$id" --exit-status
gh run view "$id" --json jobs --jq '.jobs[] | "\(.name): \(.conclusion)"'
gh run view "$id" --json jobs \
  --jq '.jobs[] | select(.name == "publish") | .steps[] | "\(.name): \(.conclusion)"'
```

A tag push registers its run a moment later, so `gh run list --limit 1` can still show the
previous tag's run, and watching that one exits 0 at once. The loop waits up to five minutes
for a run whose `headBranch` is this tag, and `test -n "$id"` fails instead of watching an
empty id. Re-run the same block to recover `id` in a later shell.

`Publish to npm` is a step inside the `publish` job, and it is `skipped` while the secret is
missing — a skipped step still leaves the job `success`.

The run-level exit code cannot tell you either of these: a skipped job leaves the run
`success`, and `Publish to npm` is a step inside `publish`, so its `skipped` only shows in the
second list.

**Done when** the run ends `success` and `publish` is `success` or `skipped`.

A skipped `publish` means `changes` saw no CLI change, so no release was created: stop here
and read Known states. Steps 7 and 8 have nothing to prove.

## 7. Prove the publish

```sh
gh release view vX.Y.Z --json assets --jq '.assets[].name'
curl -fsSL -o /tmp/openx-install.sh https://github.com/whinc/openx/releases/download/vX.Y.Z/install.sh
dir=$(mktemp -d)
OPENX_VERSION=X.Y.Z OPENX_INSTALL_DIR="$dir" sh /tmp/openx-install.sh
test "$("$dir/openx" --version | head -n 1)" = X.Y.Z
test "$(gh release view vX.Y.Z --json assets --jq '.assets | length')" -eq 10
test "$(gh release view vX.Y.Z --json body --jq .body)" = "$(git tag -l --format='%(contents)' vX.Y.Z)"
```

The body comparison is the only check on the text users read: `release-notes.md` is cut from
the tag, so a body that differs means the notes came from somewhere else.

Ten assets: four binaries, four `.gz` copies, `SHA256SUMS`, `install.sh`. The installer
reports `downloading openx-<os>-<arch>.gz`, then the binary prints the new version. Both the
URL and `OPENX_VERSION` name the tag: `releases/latest` would prove whatever is newest,
which is not this release.

When the run published to npm, `npm view @whinc/openx@X.Y.Z version` must answer `X.Y.Z`:
the two channels carry the same program only if the tag never moved.

**Done when** the asset list holds ten names, the installed binary reports `X.Y.Z`, the
release body equals the tag message, and npm answers the same version when that step ran.

## 8. Record the benchmark

`docs/performance.md` wants one row per release; the release body carries the changelog and
nothing else. `--all` measures the compiled binary and the npm tarball — the bytes users run —
where a bare run measures the working tree.

```sh
sh tests/bench.sh --all > /tmp/openx-bench.txt || exit 1
cat /tmp/openx-bench.txt
```

A pipe would take its status from `cat`, so a failed run would leave an empty file and still
pass; the redirect and `exit 1` keep an empty or partial table out of `docs/performance.md`.

Append one row to the `## Release log` table: `Version`; `Date` as `date +%F`; `Machine` copied
from the `## This machine` block and matching the previous row's machine class — stop if this
machine is not that class, the rows are not comparable; then the four medians in printed order, `compiled warm`,
`compiled cold`, `npm warm`, `npm cold`, under `Binary warm`, `Binary cold`, `npm warm`,
`npm cold`. Leave `## This machine` alone. Then:

```sh
set -eu
git fetch origin
git switch -c docs/performance-X.Y.Z origin/main
git add docs/performance.md
git commit -m "docs(performance): X.Y.Z medians"
git push -u origin docs/performance-X.Y.Z
gh pr create --base main --head docs/performance-X.Y.Z \
  --title "docs(performance): X.Y.Z medians" \
  --body "Append the X.Y.Z release benchmark medians."
pr=$(gh pr view docs/performance-X.Y.Z --json number --jq .number)
n=0
while :; do
  buckets=$(gh pr checks "$pr" --required --json bucket --jq '.[].bucket' 2>/dev/null || true)
  case $buckets in
    pass) break ;;
    *fail*|*cancel*|*error*)
      gh pr checks "$pr" >&2
      exit 1 ;;
  esac
  n=$((n + 1))
  [ "$n" -lt 60 ] || { echo "verify on PR #$pr did not finish" >&2; exit 1; }
  sleep 10
done
gh pr merge "$pr" --squash
git switch main
git pull --ff-only origin main
```

The docs PR lands after the tag on purpose: the workflow runs on tags, so it starts no
build. The release page keeps the changelog it shipped with; the numbers live here, one row per
release, so a regression is visible against the row above.

**Done when** `docs/performance.md` has an `X.Y.Z` row and it is on `origin/main`.

## 9. Return the local install

When this machine tested the release from the working tree, switch the global install back to
the released channel and prove an existing link survives:

```sh
set -eu
bun install -g --force github:whinc/openx#vX.Y.Z
test "$(openx --version | head -n 1)" = X.Y.Z
url=$(openx url <id>)
openx restart
test "$(curl -fsS -o /dev/null -w '%{http_code}' "$url")" = 200
```

**Done when** the installed CLI reports `X.Y.Z`, restart exits 0, and a pre-restart link
still answers 200.

## Known states

- **`Publish to npm` skipped**: no `NPM_TOKEN`. The release still ships. Run
  `gh secret set NPM_TOKEN` with a token allowed to publish `@whinc/openx`, and the next tag
  publishes npm as well.
- **Homebrew tap not updated**: `HOMEBREW_TAP_DEPLOY_KEY` is unset (the update step is skipped
  and the job summary says so) or the push was rejected. Store a write deploy key for
  `whinc/homebrew-tap` via `gh secret set HOMEBREW_TAP_DEPLOY_KEY`, then run
  `gh workflow run update.yml -R whinc/homebrew-tap` for this release.
- **The run is green and no release appeared**: `changes` saw no file under `src/`, `bin/`,
  `assets/`, `scripts/`, `package.json` or `bun.lock`, so the tag names a commit that never
  went through step 2. Fix that, then move the tag (see "The tag exists, and neither npm nor a
  release has `X.Y.Z`" below).
- **`Release notes` fails on "has no changelog body"**: the tag was cut with `-m` or a bare
  `git tag`, so there is nothing to publish as the body. Move the tag with
  `--cleanup=whitespace -F` (see the same item below).
- **`gate` fails**: the tag was pushed before `ci` passed on that `main` commit, the
  commit is not on `main`, or the tag names a different `package.json` version. Fix `main`,
  wait for `ci`, then move the tag if nothing shipped yet (see the item below).
- **`build` fails**: a runner or compile failure, not a code verdict. Rerun the same run with
  `gh run rerun "$id" --failed`; do not move the tag. A code or test failure must never be
  repaired by moving a tag: fix `main`, wait for `ci`, and only then re-cut a tag that has not
  published a Release or npm package.
- **A job fails before `publish`**: `gh run view "$id" --log-failed`, reusing the block in
  step 6 to recover `id`. Fix on `main`, wait for `ci`, then move the tag — do not burn a
  version number on a broken run.
- **`gh pr merge` refuses the release PR**: a required check failed or the branch fell
  behind `main`. Fix, push, or `gh pr update-branch "$pr"`, wait for `verify` again, then
  retry the merge; never `--admin` past a red check.
- **The tag exists, and neither npm nor a release has `X.Y.Z`**: merge the fixed release first
  (or land the fix through the normal PR flow) so `HEAD` is what `origin/main` holds, wait
  for `ci` on that commit to pass, then
  `git tag -f -a vX.Y.Z --cleanup=whitespace -F /tmp/openx-changelog.md HEAD` and
  `git push --force origin refs/tags/vX.Y.Z`. The tag message is the release body, so re-cut it
  from the current `/tmp/openx-changelog.md` rather than reusing the old message. Check three things first: `gh release view vX.Y.Z`
  must answer "not found", `npm view @whinc/openx@X.Y.Z` must fail, and
  `gh run list --workflow=release.yml` must show no run for this tag still in flight — one
  already past its checkout would attach the old commit's binaries to the moved tag.
- **npm published `X.Y.Z` and the release is missing**: rerun the failed job with
  `gh run rerun "$id" --failed`. The npm step sees the version and skips; `gh release create`
  then attaches binaries from that same commit.
- **npm already published `X.Y.Z`**: never move the tag. The npm step then reports the version
  as already published and skips, so `releases/download/vX.Y.Z` would ship binaries built from
  a different commit than the tarball npm holds. Cut the next patch instead.
- **A published release is broken**: cut the next patch. There is no way to replace the bytes
  under a version that already shipped.
