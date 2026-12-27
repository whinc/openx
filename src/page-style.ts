// DESIGN.md: GitHub product UI. Mona Sans VF is GitHub's web font, named first
// but never fetched: a local file browser must read the same offline, so it
// falls back to the system UI stack GitHub itself falls back to. The monospace
// stack is GitHub's own.
export const PAGE_FONT =
  '"Mona Sans VF", "Mona Sans", -apple-system, system-ui, "Segoe UI", "Noto Sans", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif, "Apple Color Emoji", "Segoe UI Emoji"';
export const PAGE_MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

// One stylesheet for every generated page, inlined: a page must not fetch a
// stylesheet, and style-src therefore allows only inline rules. The Markdown
// rules are GitHub light/dark tokens carried under Prism class names; the
// directory rules only touch their own class names.
export const PAGE_CSS = `
:root { color-scheme: light;
  --bg: #ffffff; --surface: #f6f8fa; --surface-2: #eaeef2; --hover: #eaeef2;
  --text: #1f2328; --muted: #59636e; --line: #d1d9e0; --line-muted: #d1d9e0b3;
  --line-strong: #818b98;
  --selection: rgba(208, 215, 222, .32); --focus: #0969da; --card: #ffffff;
  --accent: #0969da; --code-bg: rgba(129, 139, 152, .12);
  --btn-bg: #f6f8fa; --btn-hover: #f3f4f6; --btn-border: #d1d9e0;
  --btn-primary-bg: #1f883d; --btn-primary-hover: #1a7f37; --btn-primary-text: #ffffff;
  --backdrop: rgba(31, 35, 40, .5);
  --shadow-sheet: 0 8px 24px rgba(140, 149, 159, .2);
  --shadow-banner: 0 1px 3px rgba(31, 35, 40, .12);
  --notice-bg: #fff8c5; --notice-line: rgba(212, 167, 44, .4); --notice-text: #7d4e00;
  --notice-hover: #fffdf0; --notice-code: rgba(255, 255, 255, .7);
  --error-bg: #ffebe9; --error-line: rgba(255, 129, 130, .4); --error-text: #d1242f;
  --token-comment: #6a737d; --token-keyword: #b31d28; --token-function: #6f42c1;
  --token-number: #005cc5; --token-string: #032f62; --token-builtin: #e36209; --token-tag: #22863a;
  --pele-bg: #ffffff; --pele-fg: #1f2328; --pele-muted: #59636e; --pele-line: #1f2328;
  --pele-surface: #f6f8fa; --pele-surface-alt: #eaeef2; --pele-border: #d1d9e0; --pele-accent: #0969da;
  --pele-font: ${PAGE_FONT}; --pele-font-mono: ${PAGE_MONO}; }
/* An explicit dark theme from config overrides the OS; auto follows it. */
:root[data-theme="dark"] { color-scheme: dark;
  --bg: #0d1117; --surface: #151b23; --surface-2: #21262d; --hover: #21262d;
  --text: #f0f6fc; --muted: #9198a1; --line: #3d444d; --line-muted: #3d444db3;
  --line-strong: #656c76;
  --selection: rgba(177, 186, 196, .12); --focus: #3094ff; --card: #151b23;
  --accent: #4493f8; --code-bg: rgba(101, 108, 118, .2);
  --btn-bg: #21262d; --btn-hover: #30363d; --btn-border: #3d444d;
  --btn-primary-bg: #238636; --btn-primary-hover: #2ea043; --btn-primary-text: #ffffff;
  --backdrop: rgba(1, 4, 9, .8);
  --shadow-sheet: 0 8px 24px rgba(1, 4, 9, .8);
  --shadow-banner: 0 1px 3px rgba(1, 4, 9, .6);
  --notice-bg: rgba(187, 128, 9, .15); --notice-line: rgba(187, 128, 9, .4); --notice-text: #d29922;
  --notice-hover: rgba(187, 128, 9, .25); --notice-code: rgba(255, 255, 255, .07);
  --error-bg: rgba(248, 81, 73, .1); --error-line: rgba(248, 81, 73, .4); --error-text: #f85149;
  --token-comment: #8b949e; --token-keyword: #ff7b72; --token-function: #d2a8ff;
  --token-number: #79c0ff; --token-string: #a5d6ff; --token-builtin: #ffa657; --token-tag: #7ee787;
  --pele-bg: #0d1117; --pele-fg: #f0f6fc; --pele-muted: #9198a1; --pele-line: #c9d1d9;
  --pele-surface: #151b23; --pele-surface-alt: #21262d; --pele-border: #3d444d; --pele-accent: #4493f8; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { color-scheme: dark;
    --bg: #0d1117; --surface: #151b23; --surface-2: #21262d; --hover: #21262d;
    --text: #f0f6fc; --muted: #9198a1; --line: #3d444d; --line-muted: #3d444db3;
    --line-strong: #656c76;
    --selection: rgba(177, 186, 196, .12); --focus: #3094ff; --card: #151b23;
    --accent: #4493f8; --code-bg: rgba(101, 108, 118, .2);
    --btn-bg: #21262d; --btn-hover: #30363d; --btn-border: #3d444d;
    --btn-primary-bg: #238636; --btn-primary-hover: #2ea043; --btn-primary-text: #ffffff;
    --backdrop: rgba(1, 4, 9, .8);
    --shadow-sheet: 0 8px 24px rgba(1, 4, 9, .8);
    --shadow-banner: 0 1px 3px rgba(1, 4, 9, .6);
    --notice-bg: rgba(187, 128, 9, .15); --notice-line: rgba(187, 128, 9, .4); --notice-text: #d29922;
    --notice-hover: rgba(187, 128, 9, .25); --notice-code: rgba(255, 255, 255, .07);
    --error-bg: rgba(248, 81, 73, .1); --error-line: rgba(248, 81, 73, .4); --error-text: #f85149;
    --token-comment: #8b949e; --token-keyword: #ff7b72; --token-function: #d2a8ff;
    --token-number: #79c0ff; --token-string: #a5d6ff; --token-builtin: #ffa657; --token-tag: #7ee787;
    --pele-bg: #0d1117; --pele-fg: #f0f6fc; --pele-muted: #9198a1; --pele-line: #c9d1d9;
    --pele-surface: #151b23; --pele-surface-alt: #21262d; --pele-border: #3d444d; --pele-accent: #4493f8; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 16px/1.5 ${PAGE_FONT}; }
main { max-width: 1072px; margin: 0 auto; padding: 32px 24px 64px; }
/* GitHub Markdown headings: semibold, 24px block rhythm, a rule under the top two levels */
h1, h2, h3, h4, h5, h6 { font-weight: 600; line-height: 1.25; margin: 24px 0 16px; }
h1 { font-size: 2em; }
h2 { font-size: 1.5em; }
h3 { font-size: 1.25em; }
h4 { font-size: 1em; }
h5 { font-size: .875em; }
h6 { font-size: .85em; }
h1, h2 { padding-bottom: .3em; border-bottom: 1px solid var(--line-muted); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre { font-family: ${PAGE_MONO}; }
code { background: var(--code-bg); padding: .2em .4em; border-radius: 6px; font-size: 85%; }
/* long inline code wraps instead of widening a narrow page */
:not(pre) > code { overflow-wrap: anywhere; }
pre { background: var(--surface); border: 0; border-radius: 6px; padding: 16px; overflow: auto;
  font-size: 85%; line-height: 1.45; }
pre code { background: none; padding: 0; font-size: 100%; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid var(--line); padding: 6px 13px; }
/* a heading over left-aligned cells reads as a misalignment, and the csv table
   already aligns both to the start */
th { text-align: left; font-weight: 600; }
tr:nth-child(2n) { background: var(--surface); }
blockquote { margin: 0 0 1em; padding: 0 1em; color: var(--muted); border-left: .25em solid var(--line); }
img { max-width: 100%; }
/* a wide table scrolls inside its own box instead of pressing on the pane's edge */
main > table, section.pane > table, section.pane > div:not(.table) > table { display: block; width: fit-content;
  max-width: 100%; margin-inline: 0; overflow-x: auto; }
hr { height: 4px; padding: 0; margin: 24px 0; background: var(--line); border: 0; }
/* Prism class names, GitHub light tokens and their dark counterparts */
.token.comment, .token.prolog, .token.doctype, .token.cdata { color: var(--token-comment); }
.token.punctuation { color: var(--text); }
/* keyword red: the stock #d73a49 was 4.3:1 on the code block grey, under AA */
.token.keyword, .token.atrule, .token.property, .token.important, .token.deleted { color: var(--token-keyword); }
.token.function, .token.class-name { color: var(--token-function); }
.token.number, .token.boolean, .token.constant, .token.symbol, .token.attr-name, .token.operator, .token.variable { color: var(--token-number); }
.token.string, .token.char, .token.regex, .token.url { color: var(--token-string); }
.token.builtin { color: var(--token-builtin); }
.token.tag, .token.selector, .token.inserted { color: var(--token-tag); }
/* mermaid (pele) diagrams */
.diagram { margin: 1em 0; }
p.diagram-error { margin: 0 0 1em; color: var(--muted); font: 85%/1.6 ${PAGE_MONO}; }
/* landing page: the reason comes first, the guidance after */
.notice { margin: 0 0 28px; padding: 14px 18px; border: 1px solid var(--notice-line);
  border-radius: 6px; background: var(--notice-bg); }
.notice p { margin: 0; }
.notice .notice-title { margin: 0 0 4px; font-weight: 600; font-size: 15px; }
.notice .notice-detail { font-size: 14px; line-height: 1.5; }
.notice code { background: var(--notice-code); word-break: break-all; }
/* released session landing page */
.released-card { max-width: 560px; margin: 48px auto; padding: 28px 24px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--surface); }
.released-kicker { margin: 0 0 4px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.released-card h1 { margin: 0 0 10px; font-size: 22px; line-height: 1.3; }
.released-detail { margin: 0 0 12px; color: var(--muted); font-size: 14px; line-height: 1.6; }
.released-path { margin: 0 0 18px; word-break: break-all; }
.released-path code { padding: 2px 6px; border-radius: 6px; background: var(--code-bg); font: 12px/1.5 ${PAGE_MONO}; }
button.released-restore { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 0 12px;
  border: 1px solid var(--btn-primary-bg); border-radius: 6px; background: var(--btn-primary-bg);
  color: var(--btn-primary-text); font: 500 14px/21px ${PAGE_FONT}; cursor: pointer; }
button.released-restore:hover:not(:disabled) { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover); }
button.released-restore:disabled { opacity: .65; cursor: default; }
button.released-restore:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.released-error { margin: 12px 0 0; color: var(--error-text); font-size: 13px; line-height: 1.5; }
/* unified browser page: one tree drawer, one content column */
body.browser { min-height: 100dvh; --bar-h: 48px; }
body.browser main { padding: calc(var(--bar-h) + 16px) 24px 64px; }
body.tree-pinned main { margin-left: max(280px, calc((100vw + 280px - 1072px) / 2)); margin-right: auto; }
#tree-aside-root, aside.tree [data-slot="collapsible"] { display: contents; }
aside.tree .tree-panel { display: flex; flex-direction: column; flex: 1; min-height: 0; }
aside.tree .tree-panel[hidden] { display: none; }
/* ui-sdk's Dialog ships no styles: the backdrop and the sheet are placed here */
[data-slot="dialog-backdrop"], [data-slot="alert-dialog-backdrop"] {
  position: fixed; inset: 0; z-index: 20; background: var(--backdrop); }
[data-slot="dialog-content"].help-sheet,
[data-slot="dialog-content"].move-dialog,
[data-slot="dialog-content"].info-dialog,
[data-slot="dialog-content"].settings-dialog,
[data-slot="alert-dialog-content"].confirm-dialog { position: fixed; inset: 50% auto auto 50%; z-index: 21;
  transform: translate(-50%, -50%); width: min(380px, calc(100vw - 32px));
  border: 1px solid var(--line); border-radius: 12px; padding: 20px 24px;
  background: var(--card); color: var(--text); font: 13px/1.6 ${PAGE_FONT};
  box-shadow: var(--shadow-sheet); }
[data-slot="dialog-content"].help-sheet:focus,
[data-slot="dialog-content"].move-dialog:focus,
[data-slot="dialog-content"].info-dialog:focus,
[data-slot="dialog-content"].settings-dialog:focus,
[data-slot="alert-dialog-content"].confirm-dialog:focus { outline: none; }
[data-slot="dialog-content"].info-dialog { width: min(480px, calc(100vw - 32px)); }
[data-slot="dialog-content"].settings-dialog { width: min(420px, calc(100vw - 32px)); }
.settings-dialog [data-slot="dialog-title"] { margin: 0 0 12px; padding: 0; border: 0; font-size: 15px; }
.settings-dialog .settings-field { display: flex; align-items: flex-start; gap: 12px; margin: 0 0 18px; }
.settings-dialog [data-slot="switch"] { position: relative; flex: none; width: 34px; height: 20px; margin-top: 1px;
  padding: 0; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--surface-2); cursor: pointer; }
.settings-dialog [data-slot="switch"][data-checked] { background: var(--accent); border-color: var(--accent); }
.settings-dialog [data-slot="switch-thumb"] { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
  border-radius: 50%; background: var(--card); transition: transform .12s ease; }
.settings-dialog [data-slot="switch"][data-checked] [data-slot="switch-thumb"] { transform: translateX(14px); }
.settings-dialog [data-slot="switch"]:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.settings-dialog [data-slot="field-label"] { display: block; margin: 0 0 4px; font-weight: 600; }
.settings-dialog [data-slot="field-description"] { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.settings-dialog .info-actions { margin: 0; text-align: right; }
.settings-dialog button:not([data-slot="switch"]) { min-height: 32px; padding: 0 12px; border: 1px solid var(--btn-border);
  border-radius: 6px; background: var(--btn-bg); color: var(--text);
  font: 500 13px/1.4 ${PAGE_FONT}; cursor: pointer; }
.settings-dialog button:not([data-slot="switch"]):hover { background: var(--btn-hover); }
.info-dialog [data-slot="dialog-title"] { margin: 0 0 10px; padding: 0; border: 0; font-size: 15px; }
.info-dialog dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 14px;
  margin: 0 0 16px; }
.info-dialog dt { font: 600 12px/1.6 ${PAGE_MONO}; }
.info-dialog dd { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.info-dialog .info-actions { margin: 0; text-align: right; }
.info-dialog button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.info-dialog button:hover { background: var(--btn-hover); }
.confirm-dialog [data-slot="alert-dialog-title"] { margin: 0 0 8px; padding: 0; border: 0; font-size: 15px; }
.confirm-dialog [data-slot="alert-dialog-description"] { margin: 0 0 16px; color: var(--muted); }
.confirm-dialog .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin: 0; }
.confirm-dialog button,
.move-dialog button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.confirm-dialog button:hover,
.move-dialog button:hover { background: var(--btn-hover); }
.confirm-dialog button[data-variant="solid"],
.move-dialog button[data-variant="solid"] { background: var(--btn-primary-bg); border-color: var(--btn-primary-bg);
  color: var(--btn-primary-text); }
.confirm-dialog button[data-variant="solid"]:hover,
.move-dialog button[data-variant="solid"]:hover { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover); }
.move-form { display: flex; flex-direction: column; gap: 12px; }
.move-form [data-slot="dialog-title"] { margin: 0 0 8px; padding: 0; border: 0; font-size: 15px; }
.move-form [data-slot="dialog-description"] { margin: 0; color: var(--muted); }
.move-form [data-slot="field-label"] { display: block; margin: 0 0 4px; font-weight: 500; }
.move-form [data-slot="field-description"] { margin: 4px 0 0; color: var(--muted); }
.move-form [data-slot="field-error"] { margin: 4px 0 0; color: var(--error-text); }
.move-form input { width: 100%; font: inherit; padding: 8px 12px; border: 1px solid var(--line);
  border-radius: 6px; background: var(--bg); color: var(--text); }
.move-form input:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
.move-suggestions { list-style: none; margin: 0; padding: 0; max-height: 156px; overflow: auto;
  border: 1px solid var(--line); border-radius: 6px; }
.move-suggestions li { margin: 0; }
.move-suggestions button { display: block; width: 100%; border: 0; border-radius: 0; background: none;
  color: var(--text); text-align: left; font: 12px/1.5 ${PAGE_MONO}; padding: 4px 12px; }
.move-suggestions button:hover, .move-suggestions button:focus-visible { background: var(--hover); outline: none; }
.move-empty { margin: 0; color: var(--muted); font: 12px/1.5 ${PAGE_FONT}; }
.move-actions { display: flex; justify-content: flex-end; gap: 8px; margin: 0; }
.move-dialog button:disabled { opacity: .5; cursor: default; }
@media (pointer: coarse) { .move-dialog button, .move-form input { min-height: 44px; } }
.help-sheet [data-slot="dialog-title"] { margin: 0 0 10px; padding: 0; border: 0; font-size: 15px; }
.help-sheet dl { display: grid; grid-template-columns: max-content 1fr; gap: 5px 14px; margin: 0 0 12px; }
.help-sheet dt { font: 600 12px/1.6 ${PAGE_MONO}; }
.help-sheet dd { margin: 0; color: var(--muted); }
.help-sheet p { margin: 0 0 14px; color: var(--muted); }
.help-sheet .touch-only { display: none; }
/* a phone has no keyboard, so the sheet tells it what a thumb can do */
@media (pointer: coarse), (max-width: 900px) {
  .help-sheet .keys-only { display: none; }
  .help-sheet .touch-only { display: block; }
}
.help-sheet .help-actions { margin: 0; text-align: right; }
.help-sheet button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.help-sheet button:hover { background: var(--btn-hover); }
/* writable pages: creation buttons above the tree and a status line for errors */
aside.tree .tree-actions { display: flex; gap: 8px; padding: 8px 12px; flex: none; }
aside.tree .tree-actions button { font: 500 12px/1.4 ${PAGE_FONT}; padding: 4px 12px;
  border: 1px solid var(--btn-border); border-radius: 6px; background: var(--btn-bg); color: var(--text);
  cursor: pointer; }
aside.tree .tree-actions button:hover { background: var(--btn-hover); border-color: var(--line-strong); }
aside.tree .tree-actions button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
@media (pointer: coarse) { aside.tree .tree-actions button { min-height: 44px; } }
aside.tree p.tree-write-status { margin: 0; padding: 8px 12px; color: var(--error-text);
  background: var(--error-bg); border-bottom: 1px solid var(--error-line);
  font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-write-status[data-state="busy"] { color: var(--muted); background: var(--surface);
  border-bottom-color: var(--line); }
aside.tree p.tree-write-status[hidden] { display: none; }
/* editable file pane: top-bar Edit button, ineligible note and native textarea */
.browser-bar button.edit { font: inherit; padding: 4px 0;
  border: 0; background: none; color: var(--text); cursor: pointer; }
.browser-bar button.edit:hover { text-decoration: underline; }
.browser-bar button.edit:disabled { color: var(--muted); cursor: default; text-decoration: none; }
section.pane p.pane-edit-note { margin: 0 0 16px; color: var(--muted); font-size: 13px; line-height: 1.5; }
section.pane p.pane-edit-note[hidden] { display: none; }
section.pane.pane-editor-open > :not(.pane-editor) { display: none !important; }
section.pane div.pane-editor { display: flex; flex-direction: column; gap: 12px; }
section.pane .editor-bar { display: flex; align-items: center; gap: 8px; }
section.pane .editor-state { margin-right: auto; color: var(--muted); font-size: 13px; }
section.pane .editor-bar button, section.pane .editor-conflict button {
  font: inherit; font-size: 13px; padding: 4px 12px; border: 1px solid var(--btn-border);
  border-radius: 6px; background: var(--btn-bg); color: var(--text); cursor: pointer; }
section.pane .editor-bar button:hover, section.pane .editor-conflict button:hover { background: var(--btn-hover); }
section.pane .editor-save { background: var(--btn-primary-bg) !important; border-color: var(--btn-primary-bg) !important; color: var(--btn-primary-text) !important; }
section.pane .editor-save:hover { background: var(--btn-primary-hover) !important; border-color: var(--btn-primary-hover) !important; }
section.pane .editor-notice { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
section.pane .editor-notice[data-kind="error"] { color: var(--error-text); }
section.pane .editor-notice[hidden], section.pane .editor-conflict[hidden] { display: none; }
section.pane .editor-conflict { display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 12px; border: 1px solid var(--notice-line); border-radius: 6px;
  background: var(--notice-bg); color: var(--text); font-size: 13px; line-height: 1.5; }
section.pane .editor-conflict span { margin-right: auto; }
section.pane textarea.editor-text { width: 100%; min-height: min(60vh, 640px); padding: 12px 16px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--surface);
  color: var(--text); font: 13px/1.55 ${PAGE_MONO}; tab-size: 2; resize: vertical; }
section.pane textarea.editor-text:focus { outline: 2px solid var(--focus); outline-offset: 1px; }
/* the ui-sdk menu used by row and blank-area actions */
[data-slot="menu-content"].tree-menu-content { position: fixed; z-index: 30; display: flex; flex-direction: column;
  min-width: 160px; margin: 0; padding: 4px; border: 1px solid var(--line); border-radius: 12px;
  background: var(--card); box-shadow: var(--shadow-sheet); color: var(--text);
  font: 13px/1.4 ${PAGE_FONT}; }
.tree-menu-content [data-slot="menu-item"] { display: block; width: 100%; padding: 8px 12px; border: 0;
  border-radius: 6px; background: none; color: var(--text); text-align: left; font: inherit; cursor: pointer; }
.tree-menu-content [data-slot="menu-item"][data-highlighted] { background: var(--hover); outline: none; }
.tree-menu-content [data-slot="menu-item"][data-destructive] { color: var(--error-text); }
.tree-menu-content [data-slot="menu-separator"] { height: 1px; margin: 4px 0; background: var(--line); }
aside.tree p.tree-note { margin: auto 0 0; padding: 8px 12px; border-top: 1px solid var(--line);
  color: var(--muted); font: 12px/1.5 ${PAGE_MONO}; }
aside.tree .tree-settings { display: flex; padding: 6px 12px 10px; flex: none; }
aside.tree .tree-settings-button { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px;
  border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer;
  font: 500 12px/1.4 ${PAGE_FONT}; }
aside.tree .tree-settings-button:hover { background: var(--hover); color: var(--text); }
aside.tree .tree-settings-button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree .tree-settings-button svg { width: 14px; height: 14px; }
@media (pointer: coarse) { aside.tree .tree-settings-button { min-height: 44px; } }
/* finding nothing is not a warning: yellow is kept for what the disk did */
aside.tree p.tree-nomatch { margin: 0; padding: 8px 12px; color: var(--muted);
  border-bottom: 1px solid var(--line); background: var(--hover);
  font: 12px/1.5 ${PAGE_FONT}; }
/* still looking: the same line, without the alarm a dead end would earn */
aside.tree p.tree-nomatch[data-pending] { background: var(--surface); }
aside.tree p.tree-nomatch[hidden] { display: none; }
/* a failed request is a state the reader can recover from, not a dead end */
aside.tree p.tree-retry { margin: 0; padding: 8px 12px; display: flex; gap: 8px; align-items: center;
  justify-content: space-between; color: var(--notice-text); background: var(--notice-bg);
  border-bottom: 1px solid var(--line); font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-retry[hidden] { display: none; }
aside.tree p.tree-hidden-note { margin: 0; padding: 8px 12px; color: var(--muted);
  border-bottom: 1px solid var(--line); font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-hidden-note[hidden] { display: none; }
aside.tree p.tree-nomatch, aside.tree p.tree-retry { flex-wrap: wrap; }
aside.tree p.tree-nomatch button, aside.tree p.tree-retry button {
  font: inherit; padding: 2px 10px; border: 1px solid var(--notice-line); border-radius: 6px;
  background: var(--bg); color: var(--text); cursor: pointer; }
aside.tree p.tree-nomatch button[hidden] { display: none; }
/* nothing to list: the filter keeps its place and the list stops filling the column */
.tree-host[data-nomatches] { flex: none; }
aside.tree .tree-fallback { padding: 8px 12px; font: 12px/1.6 ${PAGE_MONO}; }
aside.tree .tree-fallback p { margin: 0 0 6px; color: var(--muted); }
aside.tree .tree-fallback ul { margin: 0; padding-left: 16px; word-break: break-all; }
aside.tree .tree-fallback a { color: var(--text); }
/* the tree's stylesheet follows the page's color-scheme, so the host inherits it;
   the selected row stays a quiet neutral fill far enough from hover to be obvious */
/* A row cut in half by the column's edge reads as a rendering fault, not as
   "more below": the last 14px of the scroll box fade out instead. */
.tree-host { display: flex; flex: 1; min-height: 0;
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent); }
.tree-host file-tree-container { flex: 1; min-height: 0;
  /* the tree's own stylesheet uses light-dark(), which reads the host's
     color-scheme; inherit so the configured page theme pins it too */
  color-scheme: inherit;
  /* the selected row is a quiet neutral fill, not a black box: the focus ring
     is only for a row the reader has moved onto without choosing it (1px grey),
     and an open file never wears a second outline around its selection */
  --trees-bg: var(--surface); --trees-fg: var(--text); --trees-fg-muted: var(--muted);
  --trees-input-bg: var(--bg); --trees-border-color: var(--line);
  --trees-selected-bg: var(--selection); --trees-selected-fg: var(--text);
  --trees-bg-muted: var(--surface-2); --trees-focus-ring-color-override: var(--focus);
  --trees-selected-focused-border-color-override: transparent;
  --trees-focus-ring-width-override: 1px; --trees-focus-ring-offset-override: -1px;
  --trees-scrollbar-thumb: var(--line-strong); }
/* No top padding: it would become the sticky header's ceiling (a scrollport's
   sticky offset starts inside its padding), leaving a band of scrolling text
   above the header. The header carries the top space itself. */
section.pane { min-width: 0; padding: 0; }
/* One hard left margin: every block in the pane starts at the same x, so the
   document has a single edge to read down. Prose and the blocks that hold
   layout - code, a table, a picture - share one 64rem column, so a table never
   runs wider than the text above it. Only the right edge is ragged, and that
   is what a column looks like. */
section.pane > * { max-width: 64rem; margin-inline: 0 auto; }
/* the header's own padding already holds the space under it */
section.pane :is(h1, h2, h3, h4, h5, h6):first-child,
section.pane > div > :is(h1, h2, h3, h4, h5, h6):first-child { margin-top: 0; }
/* the opening screen sits on the same left edge as the documents it leads to;
   centring it in a wide empty pane pulled the eye off the tree */
section.pane div.pane-empty { max-width: 64rem; width: 100%; margin: 0; display: flex; flex-direction: column;
  align-items: flex-start; padding-top: 0; }
/* the directory listing names itself for assistive tech, in the top bar's place */
section.pane div.pane-empty:not(.pane-deleted) h1 { position: absolute; width: 1px; height: 1px; padding: 0;
  margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
section.pane div.pane-empty p { margin: 0; font-size: 15px; }
section.pane div.pane-empty p.hint { margin-top: 8px; color: var(--muted); font-size: 13px; line-height: 1.6; }
/* the only way out of an empty filter: a plain link is 15px tall */
section.pane div.pane-empty p.hint a,
section.pane div.pane-empty p.hint button.pane-settings-link { display: inline-block; padding-block: 5px; }
section.pane div.pane-empty p.hint button.pane-settings-link { padding-inline: 0; border: 0;
  background: none; color: var(--accent); font: inherit; cursor: pointer; text-decoration: underline;
  text-underline-offset: 2px; }
/* the opening screen lists this level like ls -l: name, type, size, modified */
section.pane div.pane-empty .pane-listing { width: 100%; }
section.pane table.listing { margin: 0; width: 100%; max-width: 64rem;
  border-collapse: collapse; font: 14px/1.4 ${PAGE_FONT}; }
section.pane table.listing th, section.pane table.listing td
  { border: 0; border-bottom: 1px solid var(--line); padding: 6px 10px 6px 0;
    text-align: left; vertical-align: baseline; }
section.pane table.listing th { color: var(--muted); font: 500 12px/1.5 ${PAGE_FONT};
  border-bottom: 1px solid var(--line-strong); }
section.pane table.listing tr, section.pane table.listing tr:nth-child(2n) { background: none; }
section.pane table.listing td.name { overflow-wrap: anywhere; min-width: 0; }
section.pane table.listing td.name a { font-weight: 500; text-decoration: none; }
section.pane table.listing td.name a:hover { text-decoration: underline; }
section.pane table.listing tr[data-ignored="true"] td.name a { color: var(--muted); }
section.pane table.listing td.type, section.pane table.listing td.size,
section.pane table.listing td.modified { color: var(--muted); font: 12px/1.5 ${PAGE_MONO};
  white-space: nowrap; font-variant-numeric: tabular-nums; }
section.pane table.listing th.size, section.pane table.listing td.size { text-align: right; }
@media (max-width: 640px) {
  section.pane table.listing { font-size: 13px; }
  section.pane table.listing th:nth-child(2), section.pane table.listing td.type { display: none; }
  section.pane table.listing th, section.pane table.listing td { padding-right: 6px; }
}
/* keys are for keyboards: the same sentence in two voices, one shown */
section.pane .touch { display: none; }
@media (max-width: 900px) {
  section.pane .keys { display: none; }
  section.pane .touch { display: inline; }
}
/* The fixed top bar carries every bit of page chrome; the content column
   starts right under it. On a pinned tree the bar follows the content column. */
.browser-bar { position: fixed; top: 0; left: 0; right: 0; z-index: 10; height: var(--bar-h, 48px);
  background: var(--bg); border-bottom: 1px solid var(--line); }
body.tree-pinned .browser-bar { left: 280px; }
.browser-bar-inner { position: relative; display: flex; align-items: center; gap: 12px; max-width: 1072px;
  height: 100%; margin: 0 auto; padding: 0 24px; font: 400 12px/1.5 ${PAGE_FONT}; color: var(--muted); }
/* The filename and its meta live in the View info dialog; the heading stays
   in the document for the page's accessible name without taking a row. */
.browser-bar .pane-heading { position: absolute; width: 1px; height: 1px; padding: 0;
  margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.browser-bar .pane-title { margin: 0; padding: 0; border: 0;
  font: 600 20px/28px ${PAGE_FONT}; color: var(--text);
  word-break: normal; overflow-wrap: anywhere; }
.browser-bar .pane-dir { display: flex; align-items: baseline; min-width: 0; flex: 0 1 auto;
  color: var(--muted); font: 400 12px/1.5 ${PAGE_MONO}; text-decoration: none; white-space: nowrap; }
.browser-bar .pane-dir a { color: inherit; text-decoration: none; }
.browser-bar .pane-dir a:hover { color: var(--text); text-decoration: underline; }
.browser-bar .pane-dir a:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; border-radius: 2px; }
.browser-bar .pane-dir-prefix { min-width: 0; flex: 0 1 auto; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.browser-bar .pane-dir-name { flex: none; white-space: nowrap; }
.browser-bar .pane-path-actions { display: inline-flex; flex: none; gap: 8px; align-items: baseline;
  white-space: nowrap; }
.browser-bar .pane-path-actions button { font: inherit; padding: 4px 0; border: 0; background: none;
  color: var(--muted); cursor: pointer; }
.browser-bar .pane-path-actions button:hover { color: var(--text); text-decoration: underline; }
.browser-bar .pane-tools { display: flex; gap: 12px; align-items: center; flex: none; margin-left: auto;
  font-size: 12px; font-weight: 400; white-space: nowrap; }
.bar-more { display: none; position: relative; flex: none; }
.bar-more > summary { list-style: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 6px; color: var(--muted); cursor: pointer;
  font: 600 15px/1 ${PAGE_FONT}; }
.bar-more > summary::-webkit-details-marker { display: none; }
.bar-more > summary:hover, .bar-more[open] > summary { background: var(--surface); color: var(--text); }
.bar-more > summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.bar-more-panel { position: absolute; top: calc(100% + 8px); right: 0; min-width: 180px; padding: 6px;
  display: flex; flex-direction: column; gap: 2px; background: var(--surface); border: 1px solid var(--line);
  border-radius: 8px; box-shadow: var(--shadow-sheet); }
.bar-more-panel button { display: flex; align-items: center; min-height: 36px; padding: 0 10px;
  border: 0; border-radius: 6px; background: none; color: var(--text); font: 400 13px/1.4 ${PAGE_FONT};
  text-align: left; cursor: pointer; white-space: nowrap; }
.bar-more-panel button:hover { background: var(--hover); }
.bar-more-panel button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
/* openx demotes a document's first h1 to h2 for its single h1; keep GitHub's
   32px README title look on that top-level heading */
section.pane > div > h2:first-child { font-size: 32px; line-height: 1.25; }
@media (max-width: 900px) {
  body.browser { --bar-h: 56px; }
  body.browser main { padding: calc(var(--bar-h) + 12px) 16px 48px; }
  .browser-bar-inner { padding: 0 60px; gap: 8px; }
  .browser-bar .pane-path-actions { display: none; }
  .bar-more { display: block; }
  section.pane div.pane-empty { min-height: 0; padding-block: 0; justify-content: flex-start; }
}
/* A thumb is not a mouse: the controls a phone shows get targets a thumb can
   hit without changing what they look like. Every control is at least 44px in
   both directions; inline prose links keep their line box. */
@media (pointer: coarse), (max-width: 900px) {
  .browser-bar button.edit,
  .browser-bar .pane-path-actions button,
  .bar-more > summary,
  aside.tree .tree-handle,
  section.pane table.listing td.name a,
  section.pane div.pane-empty p.hint a,
  aside.tree p.tree-nomatch button, aside.tree p.tree-retry button,
  .help-sheet button,
  .info-dialog button,
  .settings-dialog button:not([data-slot="switch"]) {
    display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; min-width: 44px;
  }
  .browser-bar .pane-dir { align-items: center; min-height: 44px; }
  .browser-bar .pane-dir a { display: inline-flex; align-items: center; min-height: 44px; }
  .browser-bar button.edit { padding: 0 12px; }
  section.pane .editor-bar button, section.pane .editor-conflict button { min-height: 44px; }
  a.download-button { min-height: 44px; }
  .bar-more > summary { width: 44px; height: 44px; }
  .bar-more-panel button { min-height: 44px; }
  aside.tree .tree-handle { padding: 0 12px; }
  section.pane table.listing td { padding-block: 0; }
  aside.tree p.tree-nomatch button, aside.tree p.tree-retry button { padding: 0 12px; }
  section.pane details > summary { min-height: 44px; display: flex; align-items: center; }
}
p.empty { color: var(--muted); }
/* code and text viewer: two pre columns, both never wrapping, so a number
   stays beside its line however far the code scrolls */
div.code { display: grid; grid-template-columns: max-content max-content;
  align-items: start; overflow: auto; border: 1px solid var(--line);
  border-radius: 6px; background: var(--surface); }
div.code pre { margin: 0; border: 0; border-radius: 0; background: none; overflow: visible;
  padding: 12px 0; font: 13px/1.5 ${PAGE_MONO}; white-space: pre; tab-size: 4; }
div.code pre.gutter { position: sticky; left: 0; z-index: 1; order: -1; padding: 12px 10px 12px 14px;
  text-align: right; color: var(--token-comment); background: var(--surface); border-right: 1px solid var(--line);
  user-select: none; }
div.code pre.source { padding: 12px 16px 12px 14px; }
div.code code { background: none; padding: 0; border-radius: 0; font-size: inherit; }
/* a csv table: the head sticks while the rows scroll, and a wide or long cell
   scrolls inside the table instead of pushing the page sideways */
div.table { margin: 1em 0; max-height: 80vh; overflow: auto; }
div.table table { margin: 0; }
div.table th { position: sticky; top: 0; z-index: 1; background: var(--surface); text-align: left; }
div.table td { max-width: 42em; vertical-align: top; white-space: pre-wrap; word-break: break-word; }
p.note { color: var(--muted); font-size: 14px; }
/* "This file is empty" is a state, not a sentence that failed to render: a
   dashed placeholder says the emptiness is the answer. */
section.pane p.empty { margin: 0; padding: 16px 18px; border: 1px dashed var(--line);
  border-radius: 6px; background: var(--surface); color: var(--muted); font-size: 14px; }
/* the change banner: fixed, so a notice never moves the document */
#openx-banner { position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
  display: none; gap: 12px; align-items: center; justify-content: center;
  padding: 8px 14px; background: linear-gradient(var(--notice-bg), var(--notice-bg)), var(--bg);
  border-bottom: 1px solid var(--notice-line);
  color: var(--text); font: 13px/1.4 ${PAGE_FONT}; box-shadow: var(--shadow-banner); }
#openx-banner.show { display: flex; }
#openx-banner button { font: inherit; padding: 2px 10px; border: 1px solid var(--notice-line);
  border-radius: 6px; background: var(--card); color: var(--text); cursor: pointer; }
#openx-banner button:hover { background: var(--notice-hover); }
#openx-banner button.banner-link { padding: 0; border: 0; background: none; color: var(--accent);
  text-decoration: none; cursor: pointer; }
#openx-banner button.banner-link:hover, #openx-banner button.banner-link:focus-visible {
  background: none; text-decoration: underline; }
/* svg wrapper: the file is referenced as an image, so the shared image viewer
   shows it like a raster image; only the security note differs */
p.svg-note { position: absolute; top: 16px; left: 50%; transform: translateX(-50%); max-width: calc(100% - 32px);
  margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; text-align: center; }
/* download landing page: a file with no preview shows its icon, size and one way out */
figure.download { display: flex; flex-direction: column; align-items: center; gap: 12px; margin: 0;
  padding: 48px 24px; background: var(--surface); border: 1px solid var(--line);
  border-radius: 6px; text-align: center; }
span.download-icon { position: relative; display: block; width: 72px; height: 90px; color: var(--line-strong); }
span.download-icon svg { display: block; width: 100%; height: 100%; }
span.download-ext { position: absolute; left: 6px; right: 6px; bottom: 14px; padding: 1px 0;
  background: var(--accent); color: var(--btn-primary-text); border-radius: 3px; text-align: center;
  font: 600 10px/1.5 ${PAGE_MONO}; letter-spacing: .04em; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; }
p.download-size { margin: 0; color: var(--muted); font: 13px/1.5 ${PAGE_MONO}; }
a.download-button { display: inline-flex; align-items: center; justify-content: center;
  min-height: 32px; padding: 0 12px; border: 1px solid var(--btn-primary-bg); border-radius: 6px;
  background: var(--btn-primary-bg); color: var(--btn-primary-text); font-size: 14px; line-height: 21px;
  font-weight: 500; text-decoration: none; }
a.download-button:hover { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover);
  text-decoration: none; }
/* notebook: one block per cell, its outputs framed so a long one stays bounded.
   The cell classes are prefixed so they cannot collide with the code viewer. */
div.cell { margin: 0 0 20px; }
/* One cell is one box: the code it ran on top, what it printed below, under a
   hairline. Two identical boxes made a result look like another cell. */
div.cell.cell-code { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
div.cell.cell-code pre.source { margin: 0; border: 0; border-radius: 0; background: var(--surface); }
div.cell pre.output { margin: 0; padding: 6px 14px; border: 0; border-top: 1px solid var(--line);
  border-radius: 0; background: var(--bg); }
div.cell details { border-top: 1px solid var(--line); padding: 6px 14px; background: var(--bg);
  max-width: none; }
div.cell details > summary { cursor: pointer; }
div.cell pre.output.stream.stderr, div.cell pre.output.error { color: var(--error-text); }
div.cell pre.output.error { background: var(--error-bg); border-color: var(--error-line); }
div.cell div.output.html { margin: 8px 0 0; padding: 0 12px; border: 1px solid var(--line);
  border-radius: 6px; overflow: auto; }
div.cell img.output { display: block; margin: 8px 0 0; border: 1px solid var(--line);
  border-radius: 6px; }
div.cell details.fold { margin: 8px 0 0; }
div.cell details.fold > summary { color: var(--muted); font-size: 13px; cursor: pointer; }
div.cell details.fold > summary:hover { color: var(--text); }
/* image viewer: one fixed stage for every image, so switching never moves the
   page chrome; the controls float above its bottom edge */
.image-viewer { position: relative; width: 100%; height: max(320px, calc(100dvh - var(--bar-h, 48px) - 80px));
  --image-nav-space: 64px; }
figure.native-image, figure.svg { position: absolute; inset: 56px 16px var(--image-nav-space); margin: 0;
  display: flex; align-items: center; justify-content: center; min-height: 0; }
.image-zoom { display: flex; align-items: center; justify-content: center; width: 100%; height: 100%; min-height: 0;
  padding: 0; border: 0; border-radius: 6px; background: none; cursor: zoom-in; }
.image-zoom:focus-visible { outline: 2px solid var(--focus); outline-offset: 4px; }
.image-zoom img { display: block; width: 100%; height: 100%; object-fit: contain; }
.image-nav { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%);
  display: inline-flex; align-items: center; gap: 2px; padding: 4px;
  border: 1px solid var(--line); border-radius: 999px; background: var(--card); box-shadow: var(--shadow-banner); }
.image-nav a { display: inline-flex; align-items: center; justify-content: center; width: 32px; height: 32px;
  border-radius: 999px; color: var(--muted); text-decoration: none; }
.image-nav a:hover { background: var(--hover); color: var(--text); }
.image-nav a:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
.image-nav a svg { display: block; width: 16px; height: 16px; }
.image-counter { min-width: 3em; padding: 0 2px; color: var(--muted); font-size: 13px; font-variant-numeric: tabular-nums;
  text-align: center; }
@media (pointer: coarse) { .image-viewer { --image-nav-space: 76px; } .image-nav a { width: 44px; height: 44px; } }
/* full-screen image lightbox: a dark mask, the image stage, and quiet floating
   controls for zooming; Escape and focus belong to the ui-sdk dialog */
[data-slot="dialog-backdrop"].image-lightbox-backdrop { z-index: 59; background: rgba(1, 4, 9, .86);
  touch-action: none; overscroll-behavior: contain; }
[data-slot="dialog-content"].image-lightbox { position: fixed; inset: 0; z-index: 60; width: auto; height: auto;
  max-width: none; max-height: none; padding: 0; border: 0; border-radius: 0; background: transparent;
  box-shadow: none; color: #f0f6fc; pointer-events: none; }
.image-lightbox-title { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden;
  clip-path: inset(50%); white-space: nowrap; border: 0; }
.image-lightbox-stage { position: absolute; inset: 56px 16px 76px; display: flex; align-items: center;
  justify-content: center; overflow: hidden; touch-action: none; pointer-events: auto; }
.image-lightbox-stage.zoomed { cursor: grab; }
.image-lightbox-stage.zoomed:active { cursor: grabbing; }
.image-lightbox-stage img { display: block; width: 100%; height: 100%; object-fit: contain;
  user-select: none; -webkit-user-select: none; -webkit-user-drag: none; -webkit-touch-callout: none;
  touch-action: none; transform-origin: center center; will-change: transform; }
.image-lightbox-close { position: absolute; top: 12px; right: 16px; z-index: 1; display: inline-flex; align-items: center;
  justify-content: center; width: 36px; height: 36px; padding: 0; border: 1px solid rgba(255, 255, 255, .18);
  border-radius: 999px; background: rgba(22, 27, 34, .94); color: #f0f6fc; cursor: pointer; pointer-events: auto; }
.image-lightbox-close:hover { background: rgba(48, 54, 61, .96); }
.image-lightbox-close:focus-visible, .image-lightbox-tools button:focus-visible {
  outline: 2px solid #fff; outline-offset: 2px; }
.image-lightbox-close svg { width: 16px; height: 16px; }
.image-lightbox-tools { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%); display: inline-flex;
  align-items: center; gap: 2px; padding: 4px; border: 1px solid rgba(255, 255, 255, .18); border-radius: 999px;
  background: rgba(22, 27, 34, .94); box-shadow: 0 8px 24px rgba(0, 0, 0, .4); pointer-events: auto; }
.image-lightbox-tools button { display: inline-flex; align-items: center; justify-content: center; width: 36px;
  height: 36px; padding: 0; border: 0; border-radius: 999px; background: transparent; color: #f0f6fc; cursor: pointer; }
.image-lightbox-tools button:hover:not(:disabled) { background: rgba(255, 255, 255, .12); }
.image-lightbox-tools button:disabled { opacity: .4; cursor: default; }
.image-lightbox-tools button svg { width: 16px; height: 16px; }
.image-lightbox-tools button.image-lightbox-reset { width: auto; min-width: 4.5em; padding: 0 10px;
  font: 500 13px/1 ${PAGE_FONT}; font-variant-numeric: tabular-nums; }
@media (pointer: coarse) { .image-lightbox-close { width: 44px; height: 44px; }
  .image-lightbox-tools button { width: 44px; height: 44px; } }
figure.native-media { margin: 0; min-height: max(320px, calc(100dvh - 180px)); padding: 16px; display: flex; align-items: center; justify-content: center; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
figure.native-media video { display: block; max-width: 100%; max-height: calc(100dvh - 220px); }
figure.native-media.native-audio { min-height: 0; justify-content: flex-start; width: min(30rem, 100%); }
figure.native-media.native-audio audio { display: block; width: 100%; max-width: 30rem; }
iframe.native-frame { display: block; width: 100%; height: calc(100dvh - 190px); min-height: 60vh; border: 0; background: var(--bg); }
/* an iframe page is its own document: it fills the content area edge to edge
   under the top bar, with no centred column cap or side padding */
body.frame main { max-width: none; margin: 0; padding: var(--bar-h, 48px) 0 0; }
body.frame.tree-pinned main { margin-left: 280px; margin-right: 0; }
body.frame section.pane > iframe.native-frame { max-width: none; margin: 0; }
body.frame iframe.native-frame { height: calc(100dvh - var(--bar-h, 48px)); min-height: 0; }
/* single-file tree drawer: a quiet corner button and a left sheet */
aside.tree[data-drawer] { position: fixed; inset: 0; z-index: 45; height: auto; min-height: 0; display: block;
  background: none; border: 0; pointer-events: none; }
aside.tree[data-drawer] > * { pointer-events: auto; }
.file-tree-backdrop { position: fixed; inset: 0; z-index: 44; background: var(--backdrop); }
aside.tree[data-drawer] .tree-handle { position: fixed; top: 12px; left: 12px; z-index: 1; display: inline-flex;
  align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--muted); opacity: .58; cursor: pointer; font: 600 15px/1 ${PAGE_FONT}; }
aside.tree[data-drawer] .tree-handle:hover,
aside.tree[data-drawer] .tree-handle:focus-visible { opacity: 1; color: var(--text); background: var(--surface); }
aside.tree[data-drawer] .tree-handle:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree[data-drawer]:not([data-collapsed]) .tree-handle { display: none; }
aside.tree[data-drawer] .tree-handle .handle-label,
aside.tree[data-drawer] .tree-handle .handle-hint { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
aside.tree[data-drawer] .tree-panel { position: fixed; left: 0; top: 0; bottom: 0; z-index: 1; width: 320px; max-width: 88vw;
  border-right: 1px solid var(--line); box-shadow: var(--shadow-sheet); background: var(--surface); }
aside.tree[data-drawer] .tree-panel[hidden] { display: none; }
aside.tree[data-drawer] .file-tree-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 12px 10px 16px; flex: none; }
.file-tree-titles { flex: 1; min-width: 0; }
.file-tree-kicker { margin-bottom: 1px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.file-tree-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 14px/1.35 ${PAGE_FONT};
  color: inherit; text-decoration: none; }
.file-tree-title:hover,
.file-tree-title:focus-visible { color: var(--accent); text-decoration: underline; }
.file-tree-title:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; border-radius: 3px; }
aside.tree[data-drawer] .file-tree-close,
aside.tree[data-drawer] .file-tree-pin { flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
aside.tree[data-drawer] .file-tree-close:hover,
aside.tree[data-drawer] .file-tree-pin:hover { background: var(--hover); color: var(--text); }
aside.tree[data-drawer] .file-tree-close:focus-visible,
aside.tree[data-drawer] .file-tree-pin:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree[data-drawer] .file-tree-pin[aria-pressed="true"] { color: var(--accent); background: var(--surface-2); }
aside.tree[data-drawer] .file-tree-close svg,
aside.tree[data-drawer] .file-tree-pin svg { width: 14px; height: 14px; }
aside.tree[data-drawer]:not([data-collapsed])[data-pinned] .tree-panel { width: 280px; max-width: 280px; box-shadow: none; }
aside.tree[data-drawer] p.tree-note { display: block; }
aside.tree[data-drawer] p.tree-empty { margin: 12px 16px; color: var(--muted); font: 13px/1.5 ${PAGE_FONT}; }
@media (pointer: coarse), (max-width: 900px) {
  aside.tree[data-drawer] .tree-handle { width: 44px; height: 44px; }
  aside.tree[data-drawer] .file-tree-close { width: 44px; height: 44px; }
  aside.tree[data-drawer] .file-tree-pin { display: none; }
}
/* Before hydration a directory page paints the drawer pinned; a narrow screen
   starts folded, so the server-side pinned drawer stays hidden until then. */
@media (max-width: 900px) {
  body.tree-pinned main, body.frame.tree-pinned main { margin-left: 0; }
  body.tree-pinned .browser-bar { left: 0; }
  aside.tree[data-drawer][data-pinned]:not([data-collapsed]) .tree-panel { display: none; }
  aside.tree[data-drawer][data-pinned]:not([data-collapsed]) .tree-handle { display: inline-flex; }
}
/* open-sessions corner entry: one quiet button opening a right-hand sheet */
details.sessions-drawer { position: fixed; top: 12px; right: 12px; z-index: 46; }
details.sessions-drawer > summary { list-style: none; }
details.sessions-drawer > summary::-webkit-details-marker { display: none; }
.sessions-trigger { position: fixed; top: 12px; right: 12px; z-index: 2; width: 28px; height: 28px; display: inline-flex;
  align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 6px; background: transparent;
  color: var(--muted); opacity: .58; cursor: pointer; }
.sessions-trigger:hover, .sessions-trigger:focus-visible, details.sessions-drawer[open] .sessions-trigger {
  opacity: 1; color: var(--text); background: var(--surface); }
.sessions-trigger:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-trigger svg { width: 16px; height: 16px; }
.sessions-backdrop { position: fixed; inset: 0; z-index: 1; background: var(--backdrop); }
.sessions-panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 2; width: 320px; max-width: 88vw; display: flex;
  flex-direction: column; background: var(--surface); border-left: 1px solid var(--line); box-shadow: var(--shadow-sheet); }
.sessions-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 12px 10px 16px; }
.sessions-head > div { flex: 1; min-width: 0; }
.sessions-toolbar { padding: 0 12px 10px 16px; }
.sessions-close-released { width: 100%; min-height: 28px; padding: 4px 10px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); font: 500 12px/1.4 ${PAGE_FONT}; cursor: pointer; }
.sessions-close-released:hover:not(:disabled) { background: var(--btn-hover); border-color: var(--line-strong); }
.sessions-close-released:disabled { opacity: .5; cursor: default; }
.sessions-close-released:focus-visible, .session-action:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-error { margin: 0 16px 10px; color: var(--error-text); font: 12px/1.5 ${PAGE_FONT}; }
.sessions-kicker { margin-bottom: 1px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.sessions-title { font: 600 14px/1.35 ${PAGE_FONT}; }
.sessions-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px;
  padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
.sessions-close:hover { background: var(--hover); color: var(--text); }
.sessions-close:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-close svg { width: 14px; height: 14px; }
.sessions-body { flex: 1; min-height: 0; overflow: auto; padding: 0 8px 10px; }
.sessions-list { list-style: none; margin: 0; padding: 0; }
.session-row { display: flex; align-items: center; gap: 4px; }
.session-row .session-link { flex: 1; min-width: 0; }
.session-action { flex: none; min-height: 28px; padding: 2px 8px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); font: 500 12px/1.4 ${PAGE_FONT}; cursor: pointer; }
.session-action:hover:not(:disabled) { background: var(--btn-hover); border-color: var(--line-strong); }
.session-action:disabled { opacity: .5; cursor: default; }
.session-link { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; border-radius: 6px; color: var(--text);
  text-decoration: none; }
.session-link:hover { background: var(--hover); }
.session-link[aria-current="page"] { background: var(--selection); }
.session-link.missing { opacity: .5; }
.session-ico { flex: none; width: 15px; height: 15px; margin-top: 2px; color: var(--muted); }
.session-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.session-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 13px/1.35 ${PAGE_FONT}; }
.session-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font: 11.5px/1.4 ${PAGE_MONO}; }
.session-badge { flex: none; align-self: center; padding: 0 5px; border: 1px solid var(--line); border-radius: 999px;
  color: var(--muted); font: 10.5px/1.5 ${PAGE_FONT}; }
.session-link[aria-current="page"] .session-badge { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); color: var(--accent); }
.session-row.released .session-name { color: var(--muted); }
.session-row.released .session-badge { border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); color: var(--accent); }
.sessions-foot { margin: 8px 6px 0; padding-top: 10px; border-top: 1px solid var(--line); color: var(--muted);
  font: 11.5px/1.5 ${PAGE_FONT}; }
@media (pointer: coarse), (max-width: 900px) {
  .sessions-trigger { width: 44px; height: 44px; }
  .sessions-close { width: 44px; height: 44px; }
  .session-link { padding: 9px 8px; }
  .session-action, .sessions-close-released { min-height: 44px; }
}
`;
