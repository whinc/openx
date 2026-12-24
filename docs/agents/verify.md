# Local verification

Changes to user-visible behavior (pages, CLI output, links) are verified in a real browser against the real daemon before they are pushed or released; unit tests and e2e are not the last gate.

## Install and restart

- From the working tree: `bun update -g @whinc/openx`. When the version did not change, check the installed `assets/directory.js` hash matches the working tree before restarting.
- Run `openx restart` outside the sandbox: it writes `~/.openx/state.json`, and a sandboxed restart can stop the old daemon before that write fails, dropping existing links. The Bash sandbox only writes under the session cwd and a few listed directories; in a herdr session run it in a real pane: `herdr pane split --current --direction right --cwd <dir> --no-focus`, put the commands in a script that redirects to `/tmp/<name>.log`, `herdr pane run <pane_id> 'sh /tmp/<name>.sh'`, poll the log (`wait-output` cannot see redirected output), then `herdr pane close <pane_id>`. The same route runs `brew install`/`brew upgrade`, whose own sandbox fails inside the Bash sandbox.
- Restart keeps every existing entry and link, so reuse those links for verification instead of starting a temporary daemon.

## Isolated daemon

For previews and `docs/manual-checklist.md` runs, start a throwaway daemon instead of touching the real one; the installed binary may lag the working tree. Give it its own HOME, runtime and trash directories, with the runtime directory at mode 0700 or startup fails:

```sh
T=$(mktemp -d /tmp/openx-verify-XXXX)
mkdir -p "$T/work/sub" "$T/home" "$T/rt" "$T/trash"
chmod 700 "$T/home" "$T/rt"
printf 'a\n' > "$T/work/a.txt"
HOME="$T/home" OPENX_RUNTIME_DIR="$T/rt" OPENX_TRASH_DIR="$T/trash" \
  bun src/main.ts --no-open --idle 600 --port 18087 "$T/work"
```

It prints the token URL; run `openx close <id>` or `bun src/main.ts stop` with the same environment. Write checks need `write = true` in `$T/home/.openx/config.toml`; the idle-release check needs a second daemon with its own runtime directory and `--idle 10`.

## Browser

Drive Chrome with `agent-browser`:

- Clear the proxy variables first (`unset HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy`) or every command restarts the browser and loses the page. Always pass `--session <name>`, never the shared default, and `close` it at the end.
- `open` the token URL, then `eval` or `screenshot <absolute path>`; `errors` and `console` must both be empty. Keys go through `press <key>` (`keyboard -- press` delivers nothing). Use `set viewport 390 900` for narrow screens, `set media light|dark` to drive the `auto` theme, `tab keep live` to keep a background tab streaming, and `tab list` to see Cmd-click tabs.
- After `openx restart`, the session's cookie is dead and the token URL lands on the "Token not accepted" page; reopen in a fresh `--session` name.

The directory tree renders inside `#openx-tree`'s shadow root, which CSS selectors cannot reach; query through `.shadowRoot`:

- rows: `[role="treeitem"][data-item-path="<path>"]` (folders end with `/`); state is in `aria-expanded` and `data-item-load-state`;
- `click` on shadow rows can fail, so `eval` calling `row.click()` is more reliable; row-action menus need a real `mouse move` hover first;
- the Settings dialog is `[role="dialog"]` with `[role="switch"]` controls; hidden-entry notes are `.pane-hidden-note` and the tree footer note.
