---
name: GitHub Product UI
description: "Visual language of GitHub product pages as rendered on github.com/whinc/openx: Mona Sans VF with system-UI fallback, Primer light/dark canvas and border palette, blue links and focus rings, green primary buttons, 6px controls and 12px overlays."
observed: 2026-12-18
scope: "Visual style only. openx keeps its own tree + pane + dialog structure; this file does not ask for GitHub's site chrome, repository header, tabs or About sidebar."
---

# GitHub Product UI (observed on github.com/whinc/openx)

Measured from computed styles on `https://github.com/whinc/openx` in light and dark
themes on 2026-12-18. These are GitHub's product-page (Primer) values, not the
signed-out marketing site: no graph-paper grid, no `#08872b` marketing green, no
display-weight Mona Sans headlines. openx follows this file for visual style
(colors, type, spacing, radii, component finishes) and keeps its own page
structure.

## Tokens

The CSS custom properties in `src/page-style.ts` (`PAGE_CSS`) carry these values.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#ffffff` | `#0d1117` | page canvas |
| `--surface` | `#f6f8fa` | `#151b23` | sidebar, code blocks, table stripes, media cards |
| `--surface-2` | `#eaeef2` | `#21262d` | secondary fills in the tree |
| `--hover` | `#eaeef2` | `#21262d` | row and menu hover |
| `--text` | `#1f2328` | `#f0f6fc` | default foreground, headings, code text |
| `--muted` | `#59636e` | `#9198a1` | captions, metadata, secondary copy |
| `--line` | `#d1d9e0` | `#3d444d` | borders, table cells, rules |
| `--line-muted` | `#d1d9e0b3` | `#3d444db3` | heading rules and row separators |
| `--line-strong` | `#818b98` | `#656c76` | stronger borders, scrollbar thumbs |
| `--accent` | `#0969da` | `#4493f8` | links, active accents |
| `--focus` | `#0969da` | `#3094ff` | 2px focus outline |
| `--code-bg` | `rgba(129, 139, 152, .12)` | `rgba(101, 108, 118, .2)` | inline code background |
| `--btn-bg` / `--btn-hover` | `#f6f8fa` / `#f3f4f6` | `#21262d` / `#30363d` | secondary buttons |
| `--btn-border` | `#d1d9e0` | `#3d444d` | secondary button and input borders |
| `--btn-primary-bg` / hover | `#1f883d` / `#1a7f37` | `#238636` / `#2ea043` | primary (solid) buttons |
| danger | `#d1242f` | `#f85149` | errors and destructive actions |
| success | `#1a7f37` | `#3fb950` | success accents |
| attention | `#9a6700` | `#d29922` | warning copy |

Supporting surfaces: notice background `#fff8c5` light / `rgba(187, 128, 9, .15)`
dark with border `rgba(212, 167, 44, .4)` light / `rgba(187, 128, 9, .4)` dark;
error background `#ffebe9` light / `rgba(248, 81, 73, .1)` dark with border
`rgba(255, 129, 130, .4)` light / `rgba(248, 81, 73, .4)` dark; overlay backdrop
`rgba(31, 35, 40, .5)` light / `rgba(1, 4, 9, .8)` dark.

The Prism syntax palette stays at GitHub's light/dark token colors
(`--token-keyword: #b31d28` light, `#ff7b72` dark, etc.); it already matches the
product UI and is pinned by the test suite.

## Typography

GitHub serves Mona Sans VF as a web font. openx never fetches fonts, so it names
the face first and falls back to the same system UI stack GitHub uses:

```text
display/body: "Mona Sans VF", "Mona Sans", -apple-system, system-ui, "Segoe UI", "Noto Sans",
              Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif,
              "Apple Color Emoji", "Segoe UI Emoji"
monospace:    ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace
```

A machine with Mona Sans installed renders it; others use the system UI face.
Body/chrome copy is 14px/21px; rendered Markdown (README) is 16px/24px (1.5).

### Markdown hierarchy

All headings are weight 600, line-height 1.25, `margin: 24px 0 16px` (the first
child has no top margin). `h1` and `h2` add `padding-bottom: .3em` and a 1px
`--line-muted` bottom border.

| Element | Size | Line height | Notes |
| --- | --- | --- | --- |
| `h1` | 32px (2em) | 40px (1.25) | openx demotes a document's first `h1` to `h2`; its first top-level heading keeps the 32px h1 look |
| `h2` | 24px (1.5em) | 30px (1.25) | bottom rule |
| `h3` | 20px (1.25em) | 25px | |
| `h4` | 16px (1em) | 20px | |
| `h5` | 14px (.875em) | 17.5px | |
| `h6` | 13.6px (.85em) | 17px | muted |
| `p` | 16px | 24px | `margin: 0 0 16px` |
| inline `code` | 85% (13.6px) | inherit | `--code-bg`, `padding: .2em .4em`, radius 6px |
| `pre` / `pre code` | 85% (13.6px) | 1.45 (19.72px) | `--surface`, no border, radius 6px, 16px padding |

Lists keep GitHub's spacing (16px bottom margin, nested lists inside items),
blockquotes use `border-left: .25em solid var(--line)` with `--muted` copy, and
horizontal rules are a 4px `--line` bar with 24px vertical margins.

## Components

- **Links** — `--accent`, no underline at rest, underline on hover. Links inside
  headings inherit the heading color; links inside Markdown prose are blue.
- **Primary button** — `--btn-primary-bg` fill, white 500-weight label, 6px radius,
  32px minimum height, `0 12px` padding, 14px/21px type. Default size; dense
  sidebar controls may use 12–13px labels at 28px height.
- **Secondary button** — `--btn-bg` fill, 1px `--btn-border`, `--text` label,
  6px radius, 500 weight, 32px height (28px dense; 44px minimum on coarse
  pointers). Hover darkens the fill to `--btn-hover`.
- **Inputs** — canvas background, 1px `--line` border, 6px radius, 8×12px
  padding; focus uses a 2px `--focus` outline with a -1px offset.
- **Dialogs and menus** — `--card` background (canvas light / #151b23 dark is
  acceptable only where a raised surface is needed), 1px `--line` border, 12px
  radius, `0 8px 24px rgba(140, 149, 159, .2)` light / `0 8px 24px rgba(1, 4, 9, .8)`
  dark shadow.
- **Tables** — `border-collapse: collapse`, 1px `--line` cell borders,
  `padding: 6px 13px`, `th` weight 600 and left-aligned, `tr` separated by
  `--line-muted`, even rows filled with `--surface`. Wide tables scroll in
  their own box.
- **Code blocks** — filled `--surface` panel with a 6px radius and 16px
  padding, no border; line numbers and the code viewer pane keep the same
  panel background and hairline divider.
- **Sidebar / tree** — sidebar uses `--surface` and a 1px `--line` right border;
  header, write actions and filter share that surface and separate by spacing
  rather than horizontal rules; the selected row is a quiet neutral fill
  (`--selection`, no dark ring), hover uses `--hover`, focus uses a 1px `--focus` ring.
- **Notices** — 6px radius, 1px tinted border, generous 14×18px padding; they are
  inline blocks, not full-width banners.

## Layout and shape

- 4px spacing rhythm; 6px radius for controls, fields, code, tables and cards;
  12px radius for dialogs and menus.
- Page gutter: 24px (16px below 900px); prose and wide blocks share one 64rem
  column, single hard left edge; 900px breakpoint folds the tree into a shelf;
  390px viewports must not overflow horizontally.
- Light and dark share every token slot; switching `data-theme` or following
  `prefers-color-scheme` changes values only, never layout.

## Do's and Don'ts

- Do take colors, type, borders, radii and component finishes from this file.
- Do keep openx's own structure: file tree, path row, pane, dialogs, tree shelf.
- Do not copy GitHub's repository header, tabs, About sidebar, global nav or
  marketing sections.
- Do not reintroduce the earlier marketing-site analysis (Mona Sans display
  weights, hairline graph-paper grids, `#08872b` hero green).
- Do not fetch Mona Sans or any other font; the stack falls back to the system UI.
- Do not change Prism token colors or the pinned `--token-keyword: #b31d28`
  without updating the parity tests.
