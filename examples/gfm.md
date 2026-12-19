---
spec: https://github.github.com/gfm/
---

# GitHub Flavored Markdown

Every syntax of the GitHub Flavored Markdown specification, one small example
per construct. The specification lives at https://github.github.com/gfm/ and in
the frontmatter above. This file is also the fixture the GFM regression test
renders.

## Preliminaries

### Backslash escapes

Backslash escapes turn markup characters into text: \*not emphasis\*, \# not a
heading.

### Entity and numeric character references

Entity and numeric character references decode: &amp; &copy; &#169; &#x1F600;.

### Tabs

A leading tab expands to four spaces, so this line is an indented code block:

	const tabbed = true;

### Insecure characters

The null character U+0000 is replaced with the replacement character U+FFFD
(�) before parsing.

## Leaf blocks

### Thematic breaks

***

---

___

### ATX headings

#### ATX heading level four

### Setext headings

Setext heading level one
========================

Setext heading level two
------------------------

### Indented code blocks

    const indented = true;

### Fenced code blocks

```js
const fenced = "kept as source";
```

~~~ts
const tilde = 1;
~~~

### HTML blocks

<div class="html-block">A raw HTML block</div>

<pre class="html-pre">
first line

second line
</pre>

<!--
a comment across

a blank line
-->

### Link reference definitions

[leaf-ref]: https://example.com/leaf "Leaf reference"
A [reference link][leaf-ref] resolves from the definition above.

### Paragraphs

A paragraph of text with a soft break
that stays in the paragraph.

### Blank lines

Blank lines separate blocks.

Next paragraph after a blank line.

## Container blocks

### Block quotes

> A block quote with **inline markup**.
>
> > A nested block quote.

> Lazy continuation
stays in the quote.

### List items

- First item
- Second item

  Its second paragraph.

1. Ordered one
2. Ordered two

### Lists

- Outer
  - Nested

3. Starts at three
4. Continues at four

- Loose one

- Loose two

## Inlines

### Code spans

`inline code` and ``code with a ` backtick``.

### Emphasis and strong emphasis

*asterisks* and _underscores_ and **strong** and __strong underscores__ and
***both***; a_b_c stays literal.

### Links

[link-ref]: https://example.com/reference "Reference title"
[collapsed]: https://example.com/collapsed
[shortcut]: https://example.com/shortcut
Inline [GFM link](https://example.com/gfm "GFM title"), [full][link-ref],
[collapsed][], and [shortcut].

### Images

![Chart](chart.png "Chart image")

### Autolinks

Core angle-bracket autolinks: <https://example.com/autolink> and
<user@example.com>.

### Raw HTML

Inline <span class="inline-raw">inline raw HTML</span> and <sub>subscript</sub>
render, while <span class="event-demo" onclick="alert(1)">event handlers are
stripped</span>.

### Hard line breaks

Hard break with two spaces  
next line, and a backslash\
next line too.

### Soft line breaks

Soft break
stays a newline in the source.

### Textual content

Plain text keeps 2 < 3 and & as text, and &lt; decodes to a less-than sign.

## GFM extensions

### Tables

| Left | Center | Right |
| :--- | :----: | ----: |
| **bold** | `code` | [link](https://example.com/table) |
| escaped \| pipe | two | three |

### Task list items

- [ ] Unchecked task
- [x] Checked task
  - [ ] Nested unchecked task

### Strikethrough

~~Struck out~~ and ~single tilde struck~.

### Autolinks (extension)

Bare URLs https://example.com/bare, www.example.com, and user@example.com become
links; trailing punctuation like https://example.com/end. is not part of the
link.

### Disallowed Raw HTML

The extension escapes disallowed tags such as <script>alert(1)</script>, <iframe src="https://example.com"></iframe>, <style>body {}</style>, <title>t</title>, <textarea>x</textarea>, <xmp>x</xmp>, <noembed>x</noembed>, <noframes>x</noframes>, and <plaintext> into visible text instead of markup.

## Regression fixtures

The onerror= handler and the onclick= attribute must stay readable.

```mermaid
graph TD; A[openx file]-->B[URL]; B-->C[browser page];
```

## Deviations

openx follows GFM except for the sanitization applied to every generated page
before delivery; those differences are deliberate. An unsafe link such as
[this one](javascript:alert(1)) renders with `href="#"`, and an event handler
like the one above is removed before the page is sent:

| Construct | Status | Note |
| --- | --- | --- |
| Event handler attributes and unsafe URLs in raw HTML | intentional | `sanitizeHtml` strips `on*` attributes and rewrites unsafe schemes such as `javascript:` to `#`. |
| Active elements, void elements and inline styles in raw HTML | intentional | `sanitizeHtml` removes active elements (`object`, `embed`), void elements (`base`, `meta`, `link`) and every `style` attribute so raw HTML cannot cover the page or redirect relative URLs; GFM-disallowed tags are escaped first by tagfilter. |

No `unsupported` constructs are known; a row is added here as `unsupported` when
a verified gap cannot be fixed.
