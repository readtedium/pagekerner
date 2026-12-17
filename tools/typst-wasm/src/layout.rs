//! Where everything on a compiled page landed, as JSON, so the editor can turn it into frames.
//!
//! All lengths are in points. A matrix is `[sx, ky, kx, sy, tx, ty]` and maps an item's own
//! coordinates into its parent's: x' = sx·x + kx·y + tx, y' = ky·x + sy·y + ty.
//!
//!   { pages: [ { w, h, fill?: Paint, items: [Item] } ] }
//!   Item  group: { k:"g", m, clip?: bool, items:[Item] }
//!         text:  { k:"t", m, text, family, weight, italic, size, width, tracking, cap, fill: Paint, stroke?: Stroke }
//!         shape: { k:"s", m, geom:"rect"|"line"|"curve", w?, h?, x?, y?, d?, fill?: Paint, evenodd?, stroke?: Stroke }
//!         image: { k:"i", m, w, h }
//!   Paint  { c: Color } | { grad:"linear"|"radial"|"conic", angle, stops:[[Color, at]] } | { other: true }
//!   Color  [space, a, ...]: ["gray",l], ["cmyk",c,m,y,k] in 0..1, ["rgb",r,g,b] in 0..1; then alpha.
//!   d      flat path: ["M",x,y, "L",x,y, "C",x1,y1,x2,y2,x,y, "Z"]

use std::fmt::Write;

use typst::layout::{Abs, Frame, FrameItem, Point, Transform};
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
                if g.clip.is_some() { out.push_str(",\"clip\":true"); }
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
                    Geometry::Curve(curve) => {
                        out.push_str(",\"geom\":\"curve\",\"d\":[");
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
                }
                if let Some(fill) = &shape.fill {
                    out.push_str(",\"fill\":");
                    paint(out, fill);
                    if shape.fill_rule == FillRule::EvenOdd { out.push_str(",\"evenodd\":true"); }
                }
                if let Some(s) = &shape.stroke { stroke(out, s); }
            }
            FrameItem::Image(_, size, _) => {
                out.push_str("\"k\":\"i\",");
                matrix(out, Transform::identity(), *at);
                let _ = write!(out, ",\"w\":{},\"h\":{}", num(size.x.to_pt()), num(size.y.to_pt()));
            }
            FrameItem::Link(..) | FrameItem::Tag(_) => {}
        }
        out.push('}');
    }
    out.push(']');
}

/// One shaped run: a line, or the part of a line in one style.
fn text(out: &mut String, t: &TextItem, at: Point) {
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
    let _ = write!(out, ",\"weight\":{},\"italic\":{},\"size\":{},\"width\":{},\"tracking\":{},\"cap\":{}",
        info.variant.weight.to_number(), info.variant.style != FontStyle::Normal,
        num(t.size.to_pt()), num(t.width().to_pt()), num(Abs::pt(tracking * t.size.to_pt()).to_pt()),
        num(t.font.metrics().cap_height.at(t.size).to_pt()));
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
