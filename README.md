<p align="center">
  <img src="assets/logo.png" alt="PageKerner" width="460">
</p>

### What if Typst worked like a desktop publishing program?

Here’s the basic idea: For years, most popular desktop layout programs were built around proprietary bones, which meant that if your content was built in one document, it would only work in that one app. At times, major vendors would throw us a bone, making available export formats like IDML or making the PDF an open standard.

But when you wanted to lay something out, you were stuck with their proprietary code. Mostly for the better, HTML has largely benefited from *not* falling into this trap, allowing others to build new frameworks and new ideas. But desktop publishing, more than 40 years after its initial development, remains a closed shop.

Fortunately, technologies like [Typst](https://typst.app), a document rendering format, make it possible to design documents with code, and share them openly across an array of applications and use cases. Problem is, that still leaves visual designers out in the cold.

That’s where PageKerner comes into play. It’s kind of a provocative proof of concept, combining the visual approach of a traditional print design tool with a scripting interface. This allows for more nuanced management of code across the document, while opening up the ability for detailed layouts.

Typst doesn’t have *quite* the feature set of a mainstream design tool, but it’s getting there. (The biggest gap is probably blend modes.) PageKerner is just one way this could turn out; it’s deeply experimental, with some fudges in place for missing features, but it’s a tool that shows that we don’t have to live with the page-layout status quo forever.

![PageKerner: the visual canvas beside the live Typst source](assets/screenshot.png)

---

PageKerner is a self-contained page-layout application that runs entirely in the browser and
exports **native Typst source** plus a locally compiled PDF. No build step, no framework, no network access.

Its standout feature is the **Design | Code** dock: edit the Typst source by hand beside the visual canvas,
with both kept in sync. Changes you type apply live, and if the code doesn't parse the document is left alone
and the problem is reported. A third view, *Type Styles*, lets you lock in fonts and paragraph styles without
touching code.

## How it was built

**LLM disclosure:** PageKerner was mostly built with local language models, such as Qwen4, with some assistance from Claude. That goes for the code, the tests and most of this documentation. Treat it accordingly: it is experimental, so check anything that matters, such as colour and line breaks, against your own output before you send it to print.

## Try it

```
git clone <this repository> pagekerner && cd pagekerner
npm run dev
```

Open the address it prints. Chrome and Chromium are what it has been tested in; Firefox and Safari are untested. There is nothing to install. Some things worth poking at:

- **File ▸ New from Template…** for an invoice, a zine, a calendar or a flyer, then change anything: they are ordinary documents.
- **Paste Markdown** into a text box, or onto the empty canvas, and it is set in your paragraph styles: headings, bold and italic, links, lists, quotes and code. A long document gets as many pages as it needs. **File ▸ Import Markdown…** does the same from a file, and ⇧⌘V pastes it as plain text. Tables arrive as lines of text, and images as their alt text.
- The **Design | Code** switch in the top bar (or ⌘/): edit the Typst beside the page and watch the canvas follow. Break the code on purpose and see the error.
- **Window ▸ Type Styles**: change a font or size on a style, and every paragraph using it follows, with no code.
- **Right-click** anything for cut, copy and paste, and **Copy as Typst** (⌥⌘C) to put selected text or frames on the clipboard as Typst. The Typst it writes for the starter templates has been pasted into another Typst editor, Typesetter, without changes.
- **File ▸ Save** writes a zip you can unzip and `typst compile`; **Export** makes a PDF locally in the browser; **File ▸ Export as Typst Package…** turns your styles and swatches into a package other Typst projects can import.

It is an experiment and it has rough edges (see below). Bug reports and ideas are welcome.

## Running it

```
npm run dev               # dev server with live reload (refreshes the page when src/ changes)
npm start                 # plain static server, no reload
PORT=8123 npm run dev     # pin the port; without PORT it starts at 8080 and takes the next free one
npm test                  # layout-parity + export checks
```

Running the app needs only Node 20+ — no install step, no dependencies. The terminal prints the URL it picked.

### Docker

```
docker compose up --build              # http://localhost:8080   (HOST_PORT=3000 to change the host port)
# or
docker build -t pagekerner . && docker run --rm -p 8080:8080 pagekerner
```

The image is the static app plus the small Node server, running as a non-root user with a health check; tests, tools and notes are not copied in. On Coolify, use either the Dockerfile build pack with "Ports Exposes" set to `8080`, or the Docker Compose build pack (if it objects to the published port, remove the `ports:` block and keep `expose:`). The app keeps everything in the browser and has no database or volumes, so there is nothing to persist.

Caching: every file carries an ETag and revalidates with a `304`, so a returning browser re-downloads nothing unless it changed. Fonts and the colour profile are also cached for a week; the wasm compiler and the app's modules are always revalidated so a deploy takes effect immediately. Text, app code, uncompressed fonts and the colour profile are sent brotli- or gzip-compressed.

## Known gaps and limitations

PageKerner is an experiment, and these are the places where it falls short of a desktop publishing program or of what you might expect from "it's just Typst". The fuller table of features Typst can't express natively is further down.

**What Typst can't do, and how we fake it**

- **Blend modes and opacity** exist only in PDFs made by PageKerner. Typst has no blending, so the app patches the compiled PDF. A `.typ` compiled anywhere else renders unblended. Blending applies per object, not per group (no isolation or knockout), and images and gradient fills export unblended.
- **Text wrap around objects, drop caps, text on a path, endnotes, overprint, PDF/X output intents** have no native Typst equivalent. Some are approximated (wrap becomes a grid with spacers); some are not exported.
- **Colour management stops at preview.** Soft proofing and CMYK conversion use the bundled JapanColor 2011 profile, but Typst cannot tag a PDF with an output intent, so device CMYK values pass through unconverted. The profile may be shared but not altered or sold.
- **Small caps** are synthesised for fonts without real ones. Within a word they match Typst exactly; across the spaces of a tracked line they can drift by up to one tracking unit per word.
- **Variable fonts** work in Typst, but the canvas font parser doesn't read axis values yet, so the app ships static instances.

**How the Typst is shaped**

- **Pages are absolutely positioned.** Layout mode places every frame by coordinates, which is why the canvas and the PDF match. The Typst is valid and hand-editable, but it isn't flowing, reusable page content. "Semantic reflow" mode exists, but it is a separate and less complete export.
- **Master pages are flattened** onto each page in the exported Typst. They stay linked in the app through `// pk:` comments; delete those comments and a page falls back to guessing which items came from a master.
- **Column and gutter settings are guides only.** They are not written as Typst `page(columns:)`, since that would reflow absolutely placed content.
- **Code editing has rules.** Style definitions must come before the pages; paragraphs keep their style through `// style:` comments, and without them the parser guesses by matching settings. Code that doesn't parse is reported and never applied.

**Editing and the clipboard**

- Text copy, cut and paste work with the system clipboard as **plain text**: formatting is not carried across, so pasted text takes the formatting at the caret, and line breaks in pasted text become new paragraphs in the paragraph's style. Pasting from the right-click menu needs the browser's permission to read the clipboard (Firefox may ask you to use ⌘V instead).
- **Copy as Typst** (⌥⌘C, in Edit and the right-click menu) copies selected text as Typst markup, or selected frames as a standalone Typst document. Images referenced by the frames are not included in the copied text.
- Dragging a selection past the edge of a frame does not scroll it, and selecting across threaded frames is untested.

**Saving and packages**

- **Save** writes a zip of Typst plus the full model in comments. Edit `main.typ` elsewhere and your edits merge in on open. A bare `.typ` with no saved model opens from its code alone, loses style names, masters and swatches, and can't re-link its images. Hand-editing the embedded model comments isn't supported.
- **Export as Typst Package** carries styles, swatches and page setup, not placed frames or master content, and can't bundle fonts. Only the MIT license text is generated. It hasn't been submitted to Typst Universe or run against its checks.

**Untested**

- macOS and Windows (paths, `⌘` shortcuts), a fresh `npm install`, trackpad scrolling and dragging with the hand tool, and PDF/A and PDF/UA output in third-party validators (the compiler accepts the options; nothing has checked the results).
- The parity suites need Typst 0.15.x; another version may shift layout numbers. One case in the layout-diff suite (`KNOWN long`) is an accepted divergence: with hyphenation on, our line breaker picks a different, equally valid optimal break than Typst's on that paragraph.

## Code the canvas can't edit

The canvas edits frames, and it reads them from Typst shaped like its own export. Code that builds pages with loops, functions and the like compiles fine but has no frames to drag, so PageKerner shows a **compiled view** instead: Typst's own pages beside the Code pane. Open such a `.typ` or paste it into the Code pane. Save and Export use the code; a layout you had underneath is kept in the saved file, and **Back to layout** returns to it. The pages are shown in the browser's PDF viewer, so far tested only in Chrome.

A compiled view offers two more things:

- **Knobs** lists the numbers the code is built from (constants, function settings and the arguments passed to them). Turning one edits the code and recompiles.
- **Edit as layout…** turns Typst's finished pages into frames you can drag. Text stays editable, a regular dot screen becomes a live halftone, a box that clips becomes a **clipping group** (drag its edge to crop), and images, including inline SVG, come across as image frames. Justified lines keep their stretched spacing. Math, gradient-filled text and glyph substitutions (small caps, superscripts) become vector outlines so they look exactly right, but are no longer editable as text. This is one-way: loops and functions are not carried over, each line of text becomes its own frame (no reflow), and gradient strokes, pattern fills, links and footnotes are not carried over. Converting a stress set of eight documents, the PDF matches the original to within 0.01–1% of pixels. The original code stays with the document (**File ▸ Show Original Code**, and `original.typ` in the saved zip), and Undo reverses the conversion.

## Generate menu

Objects drawn by formula, with settings in the options bar that redraw them at any time: halftone dots, line screen, sunburst, wave lines, dot or check pattern, toner dust, torn paper, crop and registration marks, and a decorative barcode (it does not scan). With a picture selected, the halftone and line screen take their tones from it. **Misprint** adds an off-register grey ghost behind selected text, and **Cut-out Letters** turns a line of text into a ransom note of separate, editable letters.

Also on the menu: **Moiré Lines** (two nearly matching line screens in a clipping box), **Text on a Circle** (real letters, one frame each, with radius, centre, spacing and size you can change afterwards) and **Glitch Slices from Selection** (the selected objects cut into clipped bands, each shifted sideways by a seeded amount). **Object ▸ Clip Content to Group** makes any group crop its contents at its edge.

These effects keep their settings in a `// pk:` comment beside the code they drew, so editing the Code pane leaves them adjustable. Groups are written as a `#box`, so they survive code edits too.

## Starter templates

**File ▸ New from Template…** offers four plain, geometric starting points: an **invoice** (A4), a **zine** (eight A6 pages with facing spreads), a **calendar** (twelve landscape A4 pages, with the year and first weekday chosen in the dialog) and a **flyer** (A4). Each is an ordinary document: shapes, text frames, named styles and a CMYK palette, all in bundled open fonts, and each exports to Typst and compiles without warnings. Creating one replaces the current document, so save first.

Their limits are the app's limits: the invoice is a fixed layout with sample numbers and no formulas, so totals don't recalculate; the calendar's dates are fixed when you create it, and changing the year later means making a new one; changing the page size in Document Setup does not reflow the frames.

## Saving

**File ▸ Save** writes a zip: `main.typ` (your document as ordinary Typst) plus an `assets/` folder with every placed image. Unzip it and `typst compile main.typ` works anywhere. The end of `main.typ` carries the document's full model in a few comment lines, so reopening is lossless (style names, swatches, masters, guides and the rest, none of which Typst source can express). If you edit `main.typ` elsewhere, **Open** merges your edits into that model; if the code has errors, it opens the last saved version and says so. A plain `.typ` file with no model also opens, from its code alone.

## Typst packages

**File ▸ Export as Typst Package…** turns the document's design system into a package other Typst projects can import: one function per paragraph and character style (`ps-heading-1`, `cs-emphasis`), the swatches (in one `swatches` dictionary, so `import *` never shadows Typst's own colors), the page setup, a `template` function, a starter document (`typst init @local/name:0.1.0 my-doc` gives you a specimen of every style), a README and, for MIT, a LICENSE. Unzip it into Typst's `packages/local/` folder. Placed frames stay in the document: they are positioned absolutely and cannot flow into someone else's text. Fonts cannot be bundled in a package, so the README lists the ones the styles use.

## Tests

```
npm test               # node suites: round trips, layout/font parity vs Typst, colour (ICC), export
npm run test:browser   # live-app tests in headless Chrome (each starts its own server)
npm run test:all
```

The suites run from any checkout. What they need beyond Node, and what happens without it:

| Needs | For | Without it |
| --- | --- | --- |
| **Typst CLI 0.15.x** on `PATH` (or `TYPST_BIN`) | layout / font / small-caps / blend / export parity against the real compiler | those suites **skip** |
| `pdftoppm` (poppler) | pixel checks on rendered PDFs (blend modes) | those checks skip |
| `npm install` (`playwright-core`) + Chrome or Chromium | `test:browser` | the browser suites skip |

Skips are reported, never silent, and `PK_STRICT=1` turns them into failures (use it in CI).
Tool paths can be overridden per machine with environment variables (`TYPST_BIN`, `PK_PLAYWRIGHT`,
`PK_CHROME`, `APP_URL` to test a server that is already running) or a git-ignored `test/local.json`;
see `test/env.mjs`. Generated files go to the OS temp directory (`PK_TMP` to change it).
`test/probes/` holds ad-hoc exploration scripts — not part of the suite.

## Roadmap

**Built since the first notes**

- **Hand-editable Typst source.** The **Design | Code** dock edits the real Typst beside the canvas,
  kept in sync both ways and applied live; code that doesn't parse is reported and never applied.
- **Blend modes & opacity.** All 16 PDF blend modes plus opacity, previewed exactly on the canvas. Typst
  has no blending, so the PDF export marks each blended object with a unique stand-in colour and then
  patches the compiled PDF (an incremental update adding real `/BM` transparency states). The `.typ` stays
  plain Typst with a `// pk:` comment, so compiled elsewhere it simply renders unblended.

- **Starter templates**: invoice, zine, calendar and flyer, as ordinary documents.
- **Typst-first saving**: Save and Open use a Typst project zip with the model embedded; the design system exports as a Typst package.
- **Text editing**: word, line and paragraph selection by clicking, real Up/Down and Shift selection across lines, Home/End and word jumps, plain-text copy, cut and paste, **Copy as Typst**, and a clipboard-first right-click menu.
- **Type Styles**: a no-code view for paragraph and character styles, kept in sync with the canvas and the code.
- **Docker**: a `Dockerfile` and `docker-compose.yml`, and a server with ETag revalidation.

**Not built yet**

- **Blend: groups, images and gradients.** Blending applies per painted element, not per group, so there is
  no isolation or knockout yet, and images and gradient fills export unblended (the export report says so).
  A blend mode set on a group should composite the group as a unit.
- **Place into.** Targeted placement of content into a **frame** (fitted image content)
  or a **group** (a child that inherits the group's isolation/blend). This populates
  groups, which is what makes the isolation model do anything. Needs target resolution
  (topmost-container hit-test or a panel target) and fit modes (fit / fill / proportional).
- **Stacking & layout aids.** Separate the *compositing stack* (content z-order across
  layers and groups) from *layout aids* (guides, baseline grid, margins, master-page
  items) that inform placement and snapping but never composite. Guides are per-page
  already; treat them as placement inputs, not stack members. This is the prerequisite
  for group isolation and place-into.
- **Richer paragraph & character styles.** The style dialog exposes ~8 of the ~25
  attributes the model already supports (indents, keep options, drop cap, bullets /
  numbering, outline level, rules, shading, columns, tab stops, nested & grep styles).
  Flesh out the dialog into sections; the resolution chain and export already handle them.
- **Markdown import / export.** Map headings → outline level / Heading styles, lists →
  bullets / numbering, inline bold-italic → character runs, code → mono font. Linked to
  the richer-styles work: Markdown needs the fuller style model to represent structure.
- **IDML export (aspirational).** Map the document model to InDesign's IDML XML for broad
  compatibility. Ambitious schema; a lighter interim is a structured JSON / generic XML
  export that other tools can read, with IDML as the eventual full-fidelity target.

## What makes it work

**Real font metrics.** `src/render/fonts.js` parses sfnt binaries directly
(cmap, hmtx, head, hhea, OS/2, post, GPOS PairPos kerning). The editor measures and
shapes text with the *same* outlines the compiler will use — no DOM reflow, no
approximation. Verified glyph-for-glyph against `typst --format svg` output.

**Typst-accurate line breaking.** `src/render/compose.js` implements TeX's
box/glue/discretionary model with total-fit (Knuth–Plass) optimisation for justified
text and greedy first-fit for ragged text. Hyphenation uses the official
hyph-utf8 US-English patterns (`src/render/hyphenate.js`) — the same ones Typst uses.

Verified by `test/layout-diff.mjs`, which compiles the identical paragraph with the
real Typst compiler, decodes the SVG back to text, and compares line by line:

```
SAME  The arrangement of type involves selecting typefaces,
SAME  point sizes, line lengths, line spacing and letter spacing. It
SAME  also includes adjusting the space between pairs of letters
SAME  and the overall colour of a block of text on the page. Good
SAME  typography is largely invisible.
```

A key discovery: Typst's line advance is **capHeight + leading**, not
fontSize + leading. Measured across families and sizes; the composer matches exactly.

**Local PDF compilation.** `vendor/wasm/` holds the Typst 0.15 compiler, built from source by `tools/typst-wasm/`
built from the `typst` crates to WebAssembly. It runs in a worker thread, takes the
font binaries and image assets, and returns PDF bytes with structured diagnostics —
including compile-time validation of **PDF/UA-1**, **PDF/A-2b/3b**.

## Layout vs. flow

Typst is a flow typesetter; this app is a page-layout editor. The bridge:

- **Layout mode** — every frame becomes an explicitly placed block. Pages use
  `margin: 0pt` so `place()` coordinates are true page coordinates.
- **Flow mode** — reading-order export that reflows, for accessible PDF, HTML,
  or editing in Typst itself.

Typst's `columns()` collapses inside a fixed-size box, so multi-column frames are
emitted as separately-placed column boxes fed by the editor's own composer.
Threaded and split paragraphs carry hard breaks at frame boundaries so text lands
where it does on screen.

## Features Typst can't express — and what we do

138 features are catalogued in `src/export/features.js` (83 native, 46 workaround,
9 unsupported) and browsable in-app via **Window ▸ Feature Coverage Matrix**.
Every workaround is stated in the export report rather than silently dropped.

| Feature | Approach |
|---|---|
| Threaded text frames | Story composed once; each frame gets its exact line range |
| Multi-column frames | Explicit placed column boxes per column |
| Text wrap around shapes | Grid whose leading column holds shaped spacers |
| Drop shadow | Offset, tinted duplicate shape behind the object |
| Opacity / blend modes | Patched into the compiled PDF as real transparency states (`/BM`) |
| Corner styles, path booleans | Baked into explicit `#curve()` outlines |
| Type on a path | Per-glyph `rotate()` + `place()` along the sampled curve |
| Index, endnotes, conditional text | Generated as Typst-native equivalents |

## Fonts

Bundled: 16 open-licensed families (Besley, Inter, Libertinus, Work Sans, STIX Two Text, and more), all SIL OFL 1.1 — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Families that declare a Reserved Font Name are deliberately not bundled, because the build pipeline modifies fonts (instancing, subsetting).

### Google Fonts

`tools/gf.py` vendors families from the `google/fonts` repository as **static
instances**, not variable fonts:

```
python3 tools/gf.py --list              # 20 curated families
python3 tools/gf.py inter oswald        # instance + subset + write both formats
```

Instancing is required, not cosmetic. The WASM compiler registers a variable
font as a *single* face, so weight selection would silently collapse to the
default instance; and the metric parser reads one `usWeightClass` per file.
Instantiating at build time gives every weight real outlines and a correct
weight class, which is what keeps on-screen line breaking equal to the export.
Each family is subsetted to the common Latin/Cyrillic ranges.

`vendor/fonts/manifest.json` declares the resulting families with a per-file
weight, so the registry can resolve faces before any binary is fetched.

**Installing your own fonts.** Fonts ▸ Install OTF/TTF registers a file with all
three consumers — the metric parser, the browser `FontFace` (so the canvas can
draw it), and the WASM compiler (so export renders it). Before this was wired
through, a manually loaded font reached only the compiler: it would appear in
the dropdown but the editor would measure with a fallback, so screen and export
disagreed.

### Editing text

Editing happens **on the canvas**, not in an overlay. A textarea cannot reproduce
typeset text: it would use one font for a mixed-run frame, an arbitrary line
height, and the browser's own line breaking — so the caret drifted away from the
glyphs it was editing, and the frame's text appeared twice at two sizes.

Instead the canvas paints both the text and a caret computed from the same
shaped glyph positions used for painting, and a 1×1 transparent input absorbs
keystrokes and IME. Clicking places the caret by hit-testing those glyph
positions, so it lands where you clicked even in a frame mixing fonts and sizes.
Dragging from the caret selects; Shift-click extends the selection. The caret
blinks while idle and stays solid while you type or drag. Arrow keys follow real
wrapping via the laid-out lines; Return splits a paragraph carrying its style
forward.

### Editing mixed-formatting frames

A paragraph is a sequence of *runs*, each with its own font, weight, colour and
style. A plain textarea cannot represent that, so rewriting a paragraph as a
single run destroyed every formatting in it — editing a frame that mixed two
fonts silently flattened it back to the first run's attributes.

`src/core/textedit.js` diffs the edited text against the original and applies the
change surgically to the run list, so bold, italic, small caps and colour
survive ordinary typing, deleting and pasting. `test/textedit.mjs` covers
boundary cases: deletion across runs, insertion inheriting the caret's run
attributes, and run-count stability.

### Verified fidelity

`test/font-parity.mjs` compares per-glyph origin positions against the real
compiler for every vendored family:

```
12/12 exact-font cases passed  (maxΔ 0.0000pt)
```

Besley is included: six weights (400–900) plus a true italic companion, each
instanced from its own variable source rather than synthesised.

One known gap: **Inter**. It ships TrueType outlines with a `prep` hinting
program, and Typst's *hinted* advances for it are size-dependent — `H` measures
1522 units at 10pt, 1500 at 20pt, 1450 at 40pt+. The parser reads the unhinted
`hmtx` value, exact at 10pt and up to ~1.2% wide at body sizes. Every other
vendored family, including other TrueType-outlined ones (Work Sans, Oswald),
scales linearly and matches exactly, so this is Inter's hinting rather than a
defect in the reader.

### Variable fonts

`parseFont` reads `fvar` to report a variable font's weight range, and the
`name` table for family/subfamily, so user-installed fonts are identified from
the file itself rather than its filename.

Third-party components and their licenses (Typst, fonts, the Japan Color 2011 ICC profile) are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Fonts: SIL Open Font License 1.1. The Typst compiler is Apache-2.0, built from source (`tools/typst-wasm/`).

## License

PageKerner's own code is released under the [MIT License](LICENSE). Bundled third-party components keep their
own terms: the fonts (SIL Open Font License 1.1), the Typst compiler (Apache-2.0, built from source in
`tools/typst-wasm/`) and the Japan Color 2011 Coated ICC profile (shareable, but not to be altered or sold
without X-Rite's permission). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
