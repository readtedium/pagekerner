//! Where everything on a compiled page landed, as JSON, so the editor can turn it into frames.
//!
//! All lengths are in points. A matrix is `[sx, ky, kx, sy, tx, ty]` and maps an item's own
//! coordinates into its parent's: x' = sx·x + kx·y + tx, y' = ky·x + sy·y + ty.
//!
//!   { pages: [ { w, h, fill?: Paint, items: [Item] } ] }
//!   Item  group: { k:"g", m, clip?: d, items:[Item] }   (the clip outline, in the group's own coordinates)
//!         text:  { k:"t", m, text, family, weight, italic, size, width, tracking, space?, lead?, cap, fill: Paint, stroke?: Stroke }
//!         shape: { k:"s", m, geom:"rect"|"line"|"curve", w?, h?, x?, y?, d?, fill?: Paint, evenodd?, stroke?: Stroke }
//!         image: { k:"i", m, w, h, fmt: "svg"|"png"|"jpg"|"gif"|"webp"|"pdf", data: base64 }
//!   Paint  { c: Color } | { grad:"linear"|"radial"|"conic", angle, stops:[[Color, at]] } | { other: true }
//!   Color  [space, a, ...]: ["gray",l], ["cmyk",c,m,y,k] in 0..1, ["rgb",r,g,b] in 0..1; then alpha.
//!   d      flat path: ["M",x,y, "L",x,y, "C",x1,y1,x2,y2,x,y, "Z"]

use std::fmt::Write;

use typst::layout::{Abs, Frame, FrameItem, Point, Transform};
use typst::visualize::{ExchangeFormat, ImageKind, RasterFormat};
use typst::text::{FontStyle, TextItem};
use typst::visualize::{Color, CurveItem, FillRule, FixedStroke, Geometry, Gradient, LineCap, LineJoin, Paint, ProcessColor};
use typst_layout::PagedDocument;

pub fn to_json(document: &PagedDocument) -> String {
    let mut out = String::from("{\"pages\":[");
    for (i, page) in document.pages().iter().enumerate() {
        if i > 0 { out.push(','); }
        let size = page.frame.size();
        let _ = write!(out, "{{\"w\":{},\"h\":{}", num(size.x.to_pt()), num(size.y.to_pt()));
        if let Some(fill) = page.fill_or_transparent() {
            out.push_str(",\"fill\":");
            paint(&mut out, &fill);
        }
        out.push_str(",\"items\":");
        items(&mut out, &page.frame);
        out.push('}');
    }
    out.push_str("]}");
    out
}

fn num(v: f64) -> String {
    if v.is_finite() { format!("{}", (v * 10000.0).round() / 10000.0) } else { "0".into() }
}

fn string(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => { let _ = write!(out, "\\u{:04x}", c as u32); }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn matrix(out: &mut String, t: Transform, at: Point) {
    // The item sits at `at` in its frame; `t` applies inside that.
    let _ = write!(out, "\"m\":[{},{},{},{},{},{}]",
        num(t.sx.get()), num(t.ky.get()), num(t.kx.get()), num(t.sy.get()),
        num((t.tx + at.x).to_pt()), num((t.ty + at.y).to_pt()));
}

fn items(out: &mut String, frame: &Frame) {
    out.push('[');
    let mut first = true;
    for (at, item) in frame.items() {
        if matches!(item, FrameItem::Link(..) | FrameItem::Tag(_)) { continue; }
        if !first { out.push(','); }
        first = false;
        out.push('{');
        match item {
            FrameItem::Group(g) => {
                out.push_str("\"k\":\"g\",");
                matrix(out, g.transform, *at);
                if let Some(clip) = &g.clip {
                    out.push_str(",\"clip\":");
                    curve(out, clip);
                }
                out.push_str(",\"items\":");
                items(out, &g.frame);
            }
            FrameItem::Text(t) => text(out, t, *at),
            FrameItem::Shape(shape, _) => {
                out.push_str("\"k\":\"s\",");
                matrix(out, Transform::identity(), *at);
                match &shape.geometry {
                    Geometry::Rect(size) => {
                        let _ = write!(out, ",\"geom\":\"rect\",\"w\":{},\"h\":{}", num(size.x.to_pt()), num(size.y.to_pt()));
                    }
                    Geometry::Line(to) => {
                        let _ = write!(out, ",\"geom\":\"line\",\"x\":{},\"y\":{}", num(to.x.to_pt()), num(to.y.to_pt()));
                    }
                    Geometry::Curve(c) => {
                        out.push_str(",\"geom\":\"curve\",\"d\":");
                        curve(out, c);
                    }
                }
                if let Some(fill) = &shape.fill {
                    out.push_str(",\"fill\":");
                    paint(out, fill);
                    if shape.fill_rule == FillRule::EvenOdd { out.push_str(",\"evenodd\":true"); }
                }
                if let Some(s) = &shape.stroke { stroke(out, s); }
            }
            FrameItem::Image(image, size, _) => {
                out.push_str("\"k\":\"i\",");
                matrix(out, Transform::identity(), *at);
                let _ = write!(out, ",\"w\":{},\"h\":{}", num(size.x.to_pt()), num(size.y.to_pt()));
                let (fmt, data) = match image.kind() {
                    ImageKind::Svg(s) => ("svg", Some(s.data().as_slice())),
                    ImageKind::Raster(r) => (match r.format() {
                        RasterFormat::Exchange(ExchangeFormat::Png) => "png",
                        RasterFormat::Exchange(ExchangeFormat::Jpg) => "jpg",
                        RasterFormat::Exchange(ExchangeFormat::Gif) => "gif",
                        RasterFormat::Exchange(ExchangeFormat::Webp) => "webp",
                        // Raw pixels have no file form to hand back.
                        RasterFormat::Pixel(_) => "",
                    }, if matches!(r.format(), RasterFormat::Exchange(_)) { Some(r.data().as_slice()) } else { None }),
                    ImageKind::Pdf(_) => ("pdf", None),
                };
                let _ = write!(out, ",\"fmt\":\"{}\",\"data\":\"{}\"", fmt, data.map(base64).unwrap_or_default());
            }
            FrameItem::Link(..) | FrameItem::Tag(_) => {}
        }
        out.push('}');
    }
    out.push(']');
}

/// One shaped run: a line, or the part of a line in one style.
fn text(out: &mut String, t: &TextItem, at: Point) {
    // Math fonts stretch brackets, sums and integrals by choosing larger glyphs, which text cannot ask for,
    // and text cannot take a gradient. Those runs go out as outlines so they land exactly as Typst drew them.
    if t.font.font().info().family.contains("Math") || matches!(t.fill, Paint::Gradient(_)) || substituted(t) {
        outlined(out, t, at);
        return;
    }
    out.push_str("\"k\":\"t\",");
    matrix(out, Transform::identity(), at);
    out.push_str(",\"text\":");
    string(out, &t.text);
    let font = t.font.font();
    let info = font.info();
    out.push_str(",\"family\":");
    string(out, &info.family);
    // Tracking is whatever the advances carry beyond the font's own; the median ignores kerned pairs
    // and stretched spaces.
    let mut extra: Vec<f64> = t.glyphs.iter()
        .filter_map(|g| Some(g.x_advance.get() - t.font.x_advance(g.id)?.get()))
        .collect();
    extra.sort_by(f64::total_cmp);
    let tracking = extra.get(extra.len() / 2).copied().unwrap_or(0.0);
    // A justified line stretches its spaces: how wide they are against the font's own, tracking aside.
    let mut spaces: Vec<f64> = t.glyphs.iter()
        .filter(|g| t.text.get(g.range()).map_or(false, |s| !s.is_empty() && s.chars().all(char::is_whitespace)))
        .filter_map(|g| {
            let natural = t.font.x_advance(g.id)?.get();
            if natural > 0.0 { Some((g.x_advance.get() - tracking) / natural) } else { None }
        })
        .collect();
    spaces.sort_by(f64::total_cmp);
    let space = spaces.get(spaces.len() / 2).copied().unwrap_or(1.0);
    let _ = write!(out, ",\"weight\":{},\"italic\":{},\"size\":{},\"width\":{},\"tracking\":{},\"cap\":{}",
        info.variant.weight.to_number(), info.variant.style != FontStyle::Normal,
        num(t.size.to_pt()), num(t.width().to_pt()), num(Abs::pt(tracking * t.size.to_pt()).to_pt()),
        num(t.font.metrics().cap_height.at(t.size).to_pt()));
    // Leading spaces: a line frame does not set them, so the run is placed after them instead.
    let mut lead = 0.0;
    for g in &t.glyphs {
        if t.text.get(g.range()).map_or(false, |s| s.chars().all(char::is_whitespace)) { lead += g.x_advance.at(t.size).to_pt(); } else { break; }
    }
    if lead > 0.0 { let _ = write!(out, ",\"lead\":{}", num(lead)); }
    if (space - 1.0).abs() > 0.01 { let _ = write!(out, ",\"space\":{}", num(space)); }
    out.push_str(",\"fill\":");
    paint(out, &t.fill);
    if let Some(s) = &t.stroke { stroke(out, s); }
}

fn color(out: &mut String, c: &Color) {
    let alpha = c.alpha().unwrap_or(1.0) as f64;
    match c.to_process() {
        ProcessColor::Luma(l) => { let _ = write!(out, "[\"gray\",{},{}]", num(l.luma as f64), num(alpha)); }
        ProcessColor::Cmyk(k) => {
            let _ = write!(out, "[\"cmyk\",{},{},{},{},{}]", num(k.c as f64), num(k.m as f64), num(k.y as f64), num(k.k as f64), num(alpha));
        }
        _ => {
            let r = c.to_rgb();
            let _ = write!(out, "[\"rgb\",{},{},{},{}]", num(r.red as f64), num(r.green as f64), num(r.blue as f64), num(alpha));
        }
    }
}

fn stops(out: &mut String, list: &[(Color, typst::layout::Ratio)]) {
    out.push_str(",\"stops\":[");
    for (n, (c, at)) in list.iter().enumerate() {
        if n > 0 { out.push(','); }
        out.push('[');
        color(out, c);
        let _ = write!(out, ",{}]", num(at.get()));
    }
    out.push(']');
}

fn paint(out: &mut String, p: &Paint) {
    match p {
        Paint::Solid(c) => { out.push_str("{\"c\":"); color(out, c); }
        Paint::Gradient(Gradient::Linear(g)) => {
            let _ = write!(out, "{{\"grad\":\"linear\",\"angle\":{}", num(g.angle.to_deg()));
            stops(out, &g.stops);
        }
        Paint::Gradient(Gradient::Radial(g)) => { out.push_str("{\"grad\":\"radial\""); stops(out, &g.stops); }
        Paint::Gradient(Gradient::Conic(g)) => {
            let _ = write!(out, "{{\"grad\":\"conic\",\"angle\":{}", num(g.angle.to_deg()));
            stops(out, &g.stops);
        }
        Paint::Tiling(_) => out.push_str("{\"other\":true"),
    }
    out.push('}');
}

fn stroke(out: &mut String, s: &FixedStroke) {
    let _ = write!(out, ",\"stroke\":{{\"w\":{},\"cap\":\"{}\",\"join\":\"{}\",\"dash\":[",
        num(s.thickness.to_pt()),
        match s.cap { LineCap::Butt => "butt", LineCap::Round => "round", LineCap::Square => "square" },
        match s.join { LineJoin::Miter => "miter", LineJoin::Round => "round", LineJoin::Bevel => "bevel" });
    if let Some(dash) = &s.dash {
        let list: Vec<String> = dash.array.iter().map(|d| num(d.to_pt())).collect();
        out.push_str(&list.join(","));
    }
    out.push_str("],\"paint\":");
    paint(out, &s.paint);
    out.push('}');
}

/// A path as the flat list described above.
fn curve(out: &mut String, curve: &typst::visualize::Curve) {
    out.push('[');
    let p = |p: &Point| format!("{},{}", num(p.x.to_pt()), num(p.y.to_pt()));
    for (n, c) in curve.0.iter().enumerate() {
        if n > 0 { out.push(','); }
        match c {
            CurveItem::Move(a) => { let _ = write!(out, "\"M\",{}", p(a)); }
            CurveItem::Line(a) => { let _ = write!(out, "\"L\",{}", p(a)); }
            CurveItem::Cubic(a, b, c) => { let _ = write!(out, "\"C\",{},{},{}", p(a), p(b), p(c)); }
            CurveItem::Close => out.push_str("\"Z\""),
        }
    }
    out.push(']');
}

fn base64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len() / 3 * 4 + 4);
    for chunk in data.chunks(3) {
        let n = (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        out.push(T[(n >> 18) as usize & 63] as char);
        out.push(T[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { T[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { T[n as usize & 63] as char } else { '=' });
    }
    out
}

/// A run drawn as one filled curve (see `text`).
fn outlined(out: &mut String, t: &TextItem, at: Point) {
    struct Builder { d: Vec<String>, ox: f64, oy: f64, scale: f64, cur: (f64, f64) }
    impl Builder {
        fn pt(&self, x: f32, y: f32) -> (f64, f64) { (self.ox + x as f64 * self.scale, self.oy - y as f64 * self.scale) }
    }
    impl ttf_parser::OutlineBuilder for Builder {
        fn move_to(&mut self, x: f32, y: f32) { let p = self.pt(x, y); self.cur = p; self.d.push(format!("\"M\",{},{}", num(p.0), num(p.1))); }
        fn line_to(&mut self, x: f32, y: f32) { let p = self.pt(x, y); self.cur = p; self.d.push(format!("\"L\",{},{}", num(p.0), num(p.1))); }
        fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
            let (c, p) = (self.pt(x1, y1), self.pt(x, y));
            let s = self.cur;
            let (a, b) = ((s.0 + 2.0 / 3.0 * (c.0 - s.0), s.1 + 2.0 / 3.0 * (c.1 - s.1)), (p.0 + 2.0 / 3.0 * (c.0 - p.0), p.1 + 2.0 / 3.0 * (c.1 - p.1)));
            self.cur = p;
            self.d.push(format!("\"C\",{},{},{},{},{},{}", num(a.0), num(a.1), num(b.0), num(b.1), num(p.0), num(p.1)));
        }
        fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
            let (a, b, p) = (self.pt(x1, y1), self.pt(x2, y2), self.pt(x, y));
            self.cur = p;
            self.d.push(format!("\"C\",{},{},{},{},{},{}", num(a.0), num(a.1), num(b.0), num(b.1), num(p.0), num(p.1)));
        }
        fn close(&mut self) { self.d.push("\"Z\"".into()); }
    }
    out.push_str("\"k\":\"s\",");
    matrix(out, Transform::identity(), at);
    let scale = t.size.to_pt() / t.font.units_per_em();
    let mut b = Builder { d: Vec::new(), ox: 0.0, oy: 0.0, scale, cur: (0.0, 0.0) };
    let (mut x, mut y) = (0.0, 0.0);
    for g in &t.glyphs {
        b.ox = x + g.x_offset.at(t.size).to_pt();
        b.oy = -(y + g.y_offset.at(t.size).to_pt());
        let _ = t.font.ttf().outline_glyph(ttf_parser::GlyphId(g.id), &mut b);
        x += g.x_advance.at(t.size).to_pt();
        y += g.y_advance.at(t.size).to_pt();
    }
    let _ = write!(out, ",\"geom\":\"curve\",\"d\":[{}],\"fill\":", b.d.join(","));
    paint(out, &t.fill);
    if let Some(s) = &t.stroke { stroke(out, s); }
    out.push_str(",\"text\":");
    string(out, &t.text);
}

/// Whether a glyph was swapped for another by an OpenType feature (small caps, superscripts, alternates):
/// the text still says the plain letter, so a run set from it would come out wrong.
fn substituted(t: &TextItem) -> bool {
    let ttf = t.font.ttf();
    t.glyphs.iter().any(|g| {
        let Some(s) = t.text.get(g.range()) else { return false };
        let mut chars = s.chars();
        match (chars.next(), chars.next()) {
            (Some('\u{ad}'), None) => false,      // a soft hyphen is drawn as a visible hyphen at a line end
            (Some(c), None) => ttf.glyph_index(c).map_or(false, |id| id.0 != g.id),
            _ => false,
        }
    })
}
