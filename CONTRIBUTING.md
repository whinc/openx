# Contributing

Issues and feature requests live in [GitHub Issues](https://github.com/whinc/openx/issues).

## Development

Requirements: [Bun](https://bun.sh) 1.5.0 (the version CI pins) and git.

```sh
bun install
bun run typecheck
bun test
sh tests/e2e.sh
```

`main` is protected. Every change lands through a pull request:

1. Branch from `main` and open a PR.
2. The `verify` workflow runs typecheck, unit tests, e2e, packaging and both channels. It must pass, and the branch must be up to date with `main`, before merging.
3. The PR is squash merged into `main`; direct pushes are rejected, including for maintainers.

Use a conventional prefix on the PR title (`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `refactor:`).
User-visible changes are verified in a real browser against the local daemon before merging
(see `docs/agents/verify.md`).

## Releases

Releases are cut periodically from `main`. A scheduled workflow opens a `release` issue when
`main` has unreleased CLI changes since the previous tag. Maintainers follow
`.agents/skills/release/SKILL.md`: bump the version in a release PR, let `verify` pass, merge
it, then push the annotated `vX.Y.Z` tag whose bilingual message is the release body. The tag
starts `.github/workflows/release.yml`, which builds the four binaries, creates the GitHub
Release, publishes to npm when configured, and updates the Homebrew tap. Release PRs and
follow-up docs changes go through the same PR flow; nothing bypasses `main` protection.
