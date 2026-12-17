# Third-party notices

PageKerner's own code is released under the [MIT License](LICENSE). It bundles the following third-party
material under `vendor/`, which keeps its own terms. This file records what each
piece is, where it came from and the terms it comes with. It is a factual inventory, not legal advice.

## Fonts — `vendor/fonts/`, `vendor/fonts-web/`

16 families, all under the **SIL Open Font License 1.1** ([vendor/fonts/OFL-1.1.txt](vendor/fonts/OFL-1.1.txt)).
Each family's copyright line, taken from the font's own metadata, is in
[vendor/fonts/COPYRIGHTS.md](vendor/fonts/COPYRIGHTS.md): Besley, DM Sans, Inter, JetBrains Mono, Lexend,
Libertinus (Math, Mono, Sans, Serif), Manrope, Montserrat, Oswald, Roboto, Space Grotesk, STIX Two Text,
Work Sans. All embed with `fsType` 0 (installable embedding), so exporting them into PDFs is allowed.

**Modified versions.** `tools/gf.py` turns variable fonts from the Google Fonts repository into static
instances, subsets them, and writes OTF (for the Typst compiler) and WOFF2 (for the browser). Under the OFL
that makes the shipped files *Modified Versions* of the upstream fonts, which is permitted, but a Modified
Version may not use a **Reserved Font Name**. None of the bundled families declares one (families that do,
such as Lato, Playfair Display and Source Sans/Serif, were removed), and `gf.py` refuses to vendor any that
does. The fonts are not sold on their own, which the OFL also requires.

## Fallback fonts — `vendor/fonts-extra/`

DejaVu Sans Mono and New Computer Modern, the faces the Typst command line tool has built in and PageKerner
does not offer in its menus. They are unmodified copies from the `typst-assets` 0.15.1 crate and are fetched
only when a document asks for them. DejaVu is under the Bitstream Vera license (DejaVu's changes are public
domain); New Computer Modern is under the GUST Font License. The crate's notice, with the full texts, is
[vendor/fonts-extra/NOTICE](vendor/fonts-extra/NOTICE).

## Colour profiles — `vendor/icc/`

- **`jc2011coated.icc`** — *Japan Color 2011 Coated*, copyright X-Rite, Inc., made available by the Japan
  Printing Machinery Association (JPMA). Terms, as published on the
  [ICC profile registry](https://registry.color.org/profile-registry/JapanColor2011Coated): "This profile is
  made available by JPMA, with permission of X-Rite, Incorporated and may be used, embedded, exchanged, and
  shared without restriction. However, it may not be altered, or sold (whether standing alone or incorporated
  into commercial products) without written permission of X-Rite." The file here is unmodified. Do not edit
  it, and note that selling a product that includes it needs X-Rite's written permission.
- **`srgb-v4.icc`** — a minimal sRGB profile generated for this project, marked CC0 in its copyright tag.

## Typst compiler — `vendor/wasm/`

`typst_bg.wasm` is the [Typst](https://typst.app) 0.15.1 compiler (Apache-2.0, © The Typst Project
Developers) compiled to WebAssembly together with the Rust crates it depends on, built from source by
`tools/typst-wasm/` using a wrapper written for this project. The 294 crates in the module are all
permissively licensed (MIT, Apache-2.0, BSD, Zlib, Unicode-3.0, 0BSD, CC0 and similar); their license texts
are in [vendor/wasm/THIRD-PARTY-LICENSES.txt](vendor/wasm/THIRD-PARTY-LICENSES.txt). No fonts are embedded.

Earlier development used a prebuilt compiler from the npm package `@blocknote/xl-typst-compiler`, which is
licensed GPL-3.0 OR PROPRIETARY. It is no longer used or distributed; the replacement produces byte-identical
PDFs for the sample document.

## Hyphenation patterns

Compiled into Typst: patterns from the `hyph-utf8` project (various free licenses, see the Typst repository).

## Canvas hyphenation

`src/render/hyphenate.js` contains a JavaScript port of the lookup in [hypher](https://github.com/typst/hypher) 0.1.8
(MIT OR Apache-2.0, Copyright the hypher authors) and its English pattern automaton, built from the hyph-utf8
US-English patterns: Copyright (C) 1990, 2004, 2005 Gerard D.C. Kuiken. Copying and distribution of this file, with
or without modification, are permitted in any medium without royalty provided the copyright notice and this notice
are preserved.
