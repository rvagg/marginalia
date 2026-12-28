# Drawings in marginalia

A drawing opens in a tab beside the diff the user is reviewing. Write it as an HTML file, then call `draw` with its path and a title. To change it, edit the file and call `draw` again.

- Keep the file in your scratch or temporary directory. Inside the project it would show up in the diff.
- Write a fragment: no `<html>`, `<head>` or `<body>`. The page supplies fonts, colours, dark mode and the styles below.
- It's plain HTML and SVG. Scripts don't run, and it can't load fonts, images or anything else, so embed an image as a `data:` URL.
- Escape text you quote: `&lt;` for `<` and `&amp;` for `&`.
- `draw` checks the result in the user's browser and returns what looks wrong. Fix it and draw again before you reply.
- If it answers a review comment, pass its `thread_id`. The thread then links to the drawing, so your reply only has to say what to look for.
- Read the code before you draw it. A wrong arrow costs the user more than a missing one.

## Choose the form

| The user wants to know | Use |
|---|---|
| What changed in each file, which to review first, or how options compare | A table |
| How parts connect, or what happens in what order | A diagram |
| Both, as when reviewing a large change | A small diagram, then a table |
| Where something is used, or code the diff doesn't show | Code, with a note on each piece |
| How a few numbers compare, or how one changes over time | A table with `num` columns, or a chart |

- One drawing answers one question. Say what it is in the title you pass to `draw`, and don't repeat that as a heading.
- Findings, caveats and explanation go in your reply, where the user can answer them.
- In a table for a review, put files in reading order and give what to check, not only what changed.
- Draw the mechanism. Boxes named "Server" and "Client" joined by an arrow say little; name the file or function, and what passes between them.

## Code

`data-code` names a file in the project, with a line or range if you don't want all of it. The page puts those lines in the element, drawn as the diff draws them, changes included. Anything you write in the element becomes a note above the code, and `data-mark` highlights the lines to look at.

    <div data-code="src/mcp.ts:343-365" data-mark="349">Skips the channel once a command has waited.</div>
    <div data-code="src/access.ts" data-mark="12,20-24"></div>

- For every place something is used, give each its own element, with about 10 lines either side of the one you mark. Order them by what matters, and say in the note why each is worth seeing.
- With more than about ten places, show the ones that matter as code and list every other one in a table.
- To compare two pieces, put both in a `<div class="cards">`. They sit side by side, or one above the other in a narrow tab.
- Never copy code in by hand. `data-code` reads the file, so the lines and their numbers are right.
- In the tab, an excerpt and its marks keep to their code as edits move it, add to it or rewrite it. Your HTML file doesn't change. If an edit makes a note wrong, correct it and draw again, but first set every range and mark without a `data-ref` to the current line numbers. Leave those with one alone, `now` included.
- `data-ref` shows a version that doesn't change. A commit, tag or branch shows the file as it is there, and line numbers are then that version's: take them from `git show v1.2:src/a.ts`. A branch means its latest commit when you draw it, so for the code before this branch use the commit from `git merge-base`.
- `data-ref="now"` keeps a copy of the code as it is the first time you draw it, uncommitted changes included. Drawing the file again leaves the copy alone; for a newer copy, use a new file. For the current code, leave `data-ref` out.
- The user can comment on any line, as in the diff.

To let the user compare before and after an edit, draw both before you make it. The second follows your edits:

    <div class="cards">
      <div data-code="src/a.ts:12-30" data-ref="now">Before</div>
      <div data-code="src/a.ts:12-30">After</div>
    </div>

## Links into the diff

Put `data-file` on whatever stands for a file: a table row, a box's `<g>`, a word. Clicking it takes the diff there.

    <tr data-file="src/http.ts">
    <g data-file="src/http.ts:169">

The path is relative to the project's root, and the line, if given, is in the new version. A file that isn't in the diff can't be opened, so it doesn't look like a link.

To link to a place further down the drawing, give it an `id` and use `<a href="#id">`, around a word or around a box's shapes and text.

## Diagrams

Draw them by hand in inline SVG. One unit is one pixel, so set only a `viewBox`, and no width or height. The tab is about 1100 wide on a desktop with the panels closed and 660 with them open. A diagram shrinks to three quarters of its size before it scrolls sideways, so up to 800 wide fits both.

    <svg viewBox="0 0 518 96" role="img" aria-label="The mailbox holds a comment until the agent replies">
      <g class="blue" data-file="src/comments.ts">
        <rect class="box" x="1" y="20" width="200" height="56" rx="6"/>
        <text class="title middle" x="101" y="44">src/comments.ts</text>
        <text class="note middle" x="101" y="62">Holds it until answered</text>
      </g>
      <path class="line" d="M201 48H317" marker-end="url(#arrow)"/>
      <text class="note middle" x="259" y="40">wakes</text>
      <g data-file="src/delivery.ts:40">
        <rect class="box" x="317" y="20" width="200" height="56" rx="6"/>
        <text class="title middle" x="417" y="44">The agent</text>
        <text class="note middle" x="417" y="62">Reads it, then replies</text>
      </g>
    </svg>

| Class | For |
|---|---|
| `box` | A shape's fill and outline |
| `area` | A dashed outline around a group of boxes |
| `line`, `line dashed` | A connector; add `marker-end="url(#arrow)"` for its arrowhead |
| `title`, `note`, `mono` | Text: 14px bold, 12px muted, 12px monospace. Plain `<text>` is 14px |
| `middle` | Centres text on its `x` |

Text doesn't wrap in SVG, so work out the sizes:

- A box is at least as wide as its longest line: 8 per character of a `title`, 7 of a `note`, 7.5 of `mono`, plus 24.
- A box is 40 high with one line, its baseline at 25, or 56 with two, at 24 and 42.
- Leave 40 or more between boxes that a line joins, and enough for the line's label. Leave 12 between boxes in a stack.
- Put a label beside its line or above it, never across it. If text has to sit on a line, draw a `box` over the line first, and the text on that. Lines go round boxes, with square corners.
- Leave room at each edge of the viewBox, and end it just below the last thing drawn.

Lay it out so that it reads left to right or top to bottom, with the main path straight and the exceptions to one side. More than about 12 boxes is usually two drawings.

## Charts

Draw these in SVG too. Bars start at zero, share one axis, and carry their value at the end, so they need no scale. Label a line at its end instead of adding a key.

| Class | For |
|---|---|
| `bar` | A bar, in its tint's full colour |
| `plot` | A line of data |
| `grid` | Faint lines behind the data; use `line` for the axis |
| `end` | Text whose `x` is its right edge, as for labels left of an axis |

Use up to three series, in the order `blue`, `amber`, `purple`, which stay distinct to a colour-blind reader. More than that is a table.

## Tables and text

Plain `<table>`, `<h2>`, `<p>`, `<ul>`, `<pre><code>` and `<blockquote>` look as they do in a comment. Set column widths with `<col style="width: 30%">`. Put detail that only some readers want in `<details>`.

| Class | For |
|---|---|
| `num` | A cell holding a number, aligned right |
| `add`, `del` | Counts of lines added and deleted |
| `tag` | A short label in a pill |
| `cards`, `card` | A grid that fits as many columns as it has room for, and each panel in it |
| `muted` | Secondary text |
| `row` | Tags side by side |

## Colour

`blue`, `green`, `amber`, `red` and `purple` tint a `<g>`, `card` or `tag`. Colour carries meaning: use two or three, the same way throughout, and leave the rest plain. If the meaning isn't obvious, add a key. Green and red already mean added and deleted here, or good and bad.

Don't write colour values, which would break in dark mode. If a class doesn't fit, use `var(--mg-text)`, `var(--mg-text-muted)`, `var(--mg-border)`, `var(--mg-surface)` or `var(--mg-accent)`.
