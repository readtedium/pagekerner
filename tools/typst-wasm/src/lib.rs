//! PageKerner's Typst compiler for the browser.
//!
//! A thin wasm-bindgen wrapper around the official `typst` and `typst-pdf` crates (Apache-2.0).
//! It implements Typst's `World` trait over memory only: one main source, a set of asset files
//! handed in as bytes, and fonts handed in as bytes. There is no file-system, network or package
//! access, and no font is built in, so a document only renders with the fonts the page supplies.
//!
//! JavaScript API (see `vendor/wasm/typst-worker.js`):
//!   new TypstCompiler()
//!   add_font(bytes: Uint8Array) -> number          faces added (0 = not a font / already loaded)
//!   font_families() -> string[]
//!   compile_pdf(source, paths: string[], data: Uint8Array[], options)
//!       -> { pdf?: Uint8Array, compileErrors: Diag[], compileWarnings: Diag[] }
//!   layout_json(source, paths, data) -> { layout?: string, compileErrors, compileWarnings }
//!       the placed pages: groups, text runs and shapes (see `mod layout`)
//!   options: { pdfStandard?: string, tagged?: boolean, creationTimestamp?: number /* unix seconds */ }
//!   Diag: { message: string, hints: string[], line?: number /* 1-based */ }

use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};

mod layout;

use ecow::EcoVec;
use js_sys::{Array, Date, Object, Reflect, Uint8Array};
use serde::de::value::{Error as DeError, StrDeserializer};
use serde::Deserialize;
use typst::diag::{FileError, FileResult, Severity, SourceDiagnostic, Warned};
use typst::foundations::{Bytes, Datetime, Duration};
use typst_layout::PagedDocument;
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_pdf::{PdfOptions, PdfStandard, PdfStandards, Timestamp};
use wasm_bindgen::prelude::*;

/// Everything one compilation can see.
struct MemoryWorld<'a> {
    library: &'a LazyHash<Library>,
    book: &'a LazyHash<FontBook>,
    fonts: &'a [Font],
    main: FileId,
    source: Source,
    /// Asset files by their virtual path (always with a leading slash).
    files: HashMap<String, Bytes>,
    now: Datetime,
}

fn file_key(id: FileId) -> String {
    id.vpath().get_with_slash().to_string()
}

impl World for MemoryWorld<'_> {
    fn library(&self) -> &LazyHash<Library> {
        self.library
    }

    fn book(&self) -> &LazyHash<FontBook> {
        self.book
    }

    fn main(&self) -> FileId {
        self.main
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main {
            return Ok(self.source.clone());
        }
        // Text assets can be `#include`d or `#import`ed.
        let bytes = self.file(id)?;
        let text = std::str::from_utf8(&bytes).map_err(|_| FileError::InvalidUtf8)?;
        Ok(Source::new(id, text.to_string()))
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main {
            return Ok(Bytes::from_string(self.source.text().to_string()));
        }
        let key = file_key(id);
        self.files
            .get(&key)
            .cloned()
            .ok_or_else(|| FileError::NotFound(key.into()))
    }

    fn font(&self, index: usize) -> Option<Font> {
        self.fonts.get(index).cloned()
    }

    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        Some(self.now)
    }
}

/// The wasm-facing compiler. It owns the fonts (the expensive, reusable part); each
/// `compile_pdf` call builds a fresh world around them.
#[wasm_bindgen]
pub struct TypstCompiler {
    library: LazyHash<Library>,
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
    seen: HashSet<u64>,
}

#[wasm_bindgen]
impl TypstCompiler {
    #[wasm_bindgen(constructor)]
    pub fn new() -> TypstCompiler {
        console_error_panic_hook::set_once();
        TypstCompiler {
            library: LazyHash::new(Library::default()),
            book: LazyHash::new(FontBook::new()),
            fonts: Vec::new(),
            seen: HashSet::new(),
        }
    }

    /// Register every face of a font file (TTF/OTF/TTC). Identical files are added once.
    /// Returns how many faces were added: 0 means the bytes were not a font or were already loaded.
    pub fn add_font(&mut self, data: &[u8]) -> u32 {
        let mut hasher = DefaultHasher::new();
        data.hash(&mut hasher);
        if !self.seen.insert(hasher.finish()) {
            return 0;
        }
        let added: Vec<Font> = Font::iter(Bytes::new(data.to_vec())).collect();
        if added.is_empty() {
            return 0;
        }
        self.fonts.extend(added.iter().cloned());
        self.book = LazyHash::new(FontBook::from_fonts(&self.fonts));
        added.len() as u32
    }

    /// The family names of every registered face, sorted, without duplicates.
    pub fn font_families(&self) -> Array {
        let mut names: Vec<String> = self.book.families().map(|(name, _)| name.to_string()).collect();
        names.sort();
        names.dedup();
        names.into_iter().map(|n| JsValue::from_str(&n)).collect()
    }

    /// Compile Typst markup and describe where everything landed, as JSON.
    pub fn layout_json(&mut self, source: &str, paths: Array, data: Array) -> Result<JsValue, JsValue> {
        let world = self.world(source, paths, data, &Options::read(&JsValue::UNDEFINED));
        let result = Object::new();
        let Warned { output, warnings } = typst::compile::<PagedDocument>(&world);
        let mut errors: EcoVec<SourceDiagnostic> = EcoVec::new();
        match output {
            Ok(document) => {
                Reflect::set(&result, &"layout".into(), &JsValue::from_str(&layout::to_json(&document)))?;
            }
            Err(e) => errors = e,
        }
        Reflect::set(&result, &"compileErrors".into(), &diagnostics(&world, &errors, Severity::Error))?;
        Reflect::set(&result, &"compileWarnings".into(), &diagnostics(&world, &warnings, Severity::Warning))?;
        Ok(result.into())
    }

    /// Compile Typst markup to a PDF. See the module docs for the options and the result shape.
    pub fn compile_pdf(&mut self, source: &str, paths: Array, data: Array, options: JsValue) -> Result<JsValue, JsValue> {
        let opts = Options::read(&options);
        let world = self.world(source, paths, data, &opts);

        let result = Object::new();
        let Warned { output, warnings } = typst::compile::<PagedDocument>(&world);
        let mut errors: EcoVec<SourceDiagnostic> = EcoVec::new();
        let mut pdf: Option<Vec<u8>> = None;

        match output {
            Ok(document) => match opts.pdf_options() {
                Ok(pdf_options) => match typst_pdf::pdf(&document, &pdf_options) {
                    Ok(bytes) => pdf = Some(bytes),
                    Err(e) => errors = e,
                },
                Err(message) => errors.push(SourceDiagnostic::error(typst::syntax::Span::detached(), message)),
            },
            Err(e) => errors = e,
        }

        if let Some(bytes) = pdf {
            Reflect::set(&result, &"pdf".into(), &Uint8Array::from(bytes.as_slice()))?;
        }
        Reflect::set(&result, &"compileErrors".into(), &diagnostics(&world, &errors, Severity::Error))?;
        Reflect::set(&result, &"compileWarnings".into(), &diagnostics(&world, &warnings, Severity::Warning))?;
        Ok(result.into())
    }
}

impl TypstCompiler {
    /// One compilation's view: the source, its asset files and the registered fonts.
    fn world(&self, source: &str, paths: Array, data: Array, opts: &Options) -> MemoryWorld<'_> {
        let mut files = HashMap::new();
        for (i, path) in paths.iter().enumerate() {
            if let (Some(path), Ok(bytes)) = (path.as_string(), data.get(i as u32).dyn_into::<Uint8Array>()) {
                let key = if path.starts_with('/') { path } else { format!("/{path}") };
                files.insert(key, Bytes::new(bytes.to_vec()));
            }
        }
        let main = RootedPath::new(VirtualRoot::Project, VirtualPath::new("/main.typ").expect("valid path")).intern();
        MemoryWorld {
            library: &self.library,
            book: &self.book,
            fonts: &self.fonts,
            main,
            source: Source::new(main, source.to_string()),
            files,
            now: opts.now(),
        }
    }
}

impl Default for TypstCompiler {
    fn default() -> Self {
        Self::new()
    }
}

/// Settings read from the JavaScript options object.
struct Options {
    standard: Option<String>,
    tagged: bool,
    timestamp: Option<f64>,
}

impl Options {
    fn read(value: &JsValue) -> Options {
        let get = |key: &str| Reflect::get(value, &key.into()).ok().filter(|v| !v.is_undefined() && !v.is_null());
        Options {
            standard: get("pdfStandard").and_then(|v| v.as_string()).filter(|s| !s.is_empty()),
            tagged: get("tagged").and_then(|v| v.as_bool()).unwrap_or(true),
            timestamp: get("creationTimestamp").and_then(|v| v.as_f64()),
        }
    }

    /// The date `datetime.today()` reports and the PDF is stamped with: the given timestamp, or now (UTC).
    fn now(&self) -> Datetime {
        let date = match self.timestamp {
            Some(seconds) => Date::new(&JsValue::from_f64(seconds * 1000.0)),
            None => Date::new_0(),
        };
        Datetime::from_ymd_hms(
            date.get_utc_full_year() as i32,
            date.get_utc_month() as u8 + 1,
            date.get_utc_date() as u8,
            date.get_utc_hours() as u8,
            date.get_utc_minutes() as u8,
            date.get_utc_seconds() as u8,
        )
        .unwrap_or_else(|| Datetime::from_ymd(1970, 1, 1).expect("valid date"))
    }

    fn pdf_options(&self) -> Result<PdfOptions, String> {
        let mut options = PdfOptions::default();
        options.tagged = self.tagged;
        options.timestamp = Some(Timestamp::new_utc(self.now()));
        if let Some(name) = &self.standard {
            let standard = PdfStandard::deserialize(StrDeserializer::<DeError>::new(name))
                .map_err(|_| format!("unknown PDF standard \"{name}\""))?;
            options.standards = PdfStandards::new(&[standard]).map_err(|e| e.message().to_string())?;
        }
        Ok(options)
    }
}

/// Convert Typst diagnostics to plain JavaScript objects, keeping only those of the given severity.
fn diagnostics(world: &MemoryWorld, list: &EcoVec<SourceDiagnostic>, severity: Severity) -> Array {
    let out = Array::new();
    for d in list.iter().filter(|d| d.severity == severity) {
        let item = Object::new();
        let _ = Reflect::set(&item, &"message".into(), &JsValue::from_str(&d.message));
        let hints: Array = d.hints.iter().map(|h| JsValue::from_str(&h.v)).collect();
        let _ = Reflect::set(&item, &"hints".into(), &hints);
        if let Some(range) = world.range(d.span) {
            if let Some(line) = world.source.lines().byte_to_line(range.start) {
                let _ = Reflect::set(&item, &"line".into(), &JsValue::from_f64((line + 1) as f64));
            }
        }
        out.push(&item);
    }
    out
}
