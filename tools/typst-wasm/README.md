# typst-wasm

PageKerner's in-browser PDF compiler: the official [Typst](https://typst.app) 0.15.1 crates (Apache-2.0)
compiled to WebAssembly behind a small wrapper (`src/lib.rs`) that is original to this project. The wrapper
implements Typst's `World` trait in memory — one main source, assets and fonts passed in as bytes — with no
file-system, network, package or built-in font access.

`build.sh` produces `vendor/wasm/typst_bg.wasm` (+ `.br`) and `vendor/wasm/typst-glue.js`. The toolchain
requirements are listed at the top of that script. `Cargo.lock` is committed so the dependency set is pinned.
