# Local verification

Changes to user-visible behavior (pages, CLI output, links) are verified in a real browser against the real daemon before they are pushed or released; unit tests and e2e are not the last gate.

## Install and restart

- From the working tree: `bun update -g @whinc/openx`. When the version did not change, check the installed `assets/directory.js` hash matches the working tree before restarting.
- Run `openx restart` outside the sandbox: it writes `~/.openx/state.json`, and a sandboxed restart can stop the old daemon before that write fails, dropping existing links. The Bash sandbox only writes under the session cwd and a few listed directories; in a herdr session run it in a real pane: `herdr pane split --current --direction right --cwd <dir> --no-focus`, put the commands in a script that redirects to `/tmp/<name>.log`, `herdr pane run <pane_id> 'sh /tmp/<name>.sh'`, poll the log (`wait-output` cannot see redirected output), then `herdr pane close <pane_id>`. The same route runs `brew install`/`brew upgrade`, whose own sandbox fails inside the Bash sandbox.
- Restart keeps every existing entry and link, so reuse those links for verification instead of starting a temporary daemon.

## Browser

Drive Chrome through `opencli browser` on a tab you created: `tabs.create` → `tabs.group` → activate → `bind` → navigate. `chrome call <method>` takes its positional arguments as a JSON array (for example `tabs.update '[<tabId>,{"active":true}]'`). Confirm the `bind` receipt URL is your own tab before navigating; if it is not, `unbind` and retry. End with `close`, `unbind` and `tabs.remove`, and restore any preference you toggled.

The directory tree renders inside `#openx-tree`'s shadow root:

- rows: `[role="treeitem"][data-item-path="<path>"]` (folders end with `/`); state is in `aria-expanded` and `data-item-load-state`;
- `click` on shadow rows can fail, so `opencli browser eval` calling `row.click()` is more reliable;
- the Settings dialog is `[role="dialog"]` with `[role="switch"]` controls; hidden-entry notes are `.pane-hidden-note` and the tree footer note.
