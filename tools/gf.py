#!/usr/bin/env python3
"""
Vendor a Google Font as static instances for PageKerner.

The WASM Typst compiler accepts OTF/TTF but not WOFF2, and it registers a
variable font as a single face — so weight selection would silently collapse
to the default instance. This script reads a font from the google/fonts
repository, instantiates it across the `wght` axis, and writes:

  vendor/fonts/<Name>-<Style>.otf      for the Typst compiler + metric parser
  vendor/fonts-web/<Name>-<Style>.woff2 for the browser UI and canvas

Instanceing is done with fontTools, so the outlines the editor measures are
byte-identical to the ones the compiler renders. That is what keeps line
breaking on screen matching the export.

Usage:
  python3 tools/gf.py roboto inter oswald
  python3 tools/gf.py --all-popular
  python3 tools/gf.py --list
"""
import argparse
import io
import os
import re
import sys
import urllib.request
import urllib.parse
import zipfile

try:
    from fontTools.ttLib import TTFont, newTable
    from fontTools.varLib import instancer
    from fontTools.subset import Subsetter, Options
except ImportError:
    sys.exit("fontTools is required: pip install fonttools brotli")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DIR = os.path.join(ROOT, "vendor", "fonts")
WEB_DIR = os.path.join(ROOT, "vendor", "fonts-web")
GH = "https://raw.githubusercontent.com/google/fonts/main"

# Common Latin ranges; the full CJK/Devanagari sets are enormous and most
# documents do not need them at first.
LARGE_RANGES = [
    "U+0000-00FF",    # Basic Latin + Latin-1 Supplement
    "U+0100-017F",    # Latin Extended-A
    "U+0180-024F",    # Latin Extended-B
    "U+0259", "U+02BB-02BC", "U+02C6-02C7", "U+02DA", "U+02DC",
    "U+0300-036F",    # Combining diacritics
    "U+0400-045F",    # Cyrillic
    "U+1E00-1EFF",    # Latin Extended Additional
    "U+2000-206F",    # General punctuation
    "U+2070-209F", "U+20A0-20BF", "U+2116", "U+2122", "U+2190-21FF",
    "U+2202", "U+2206", "U+220F", "U+2211", "U+221A", "U+221E",
    "U+222B", "U+2248", "U+2260", "U+2264", "U+2265",
    "U+FB00-FB04",    # Ligatures
    "U+FEFF", "U+FFFD",
]

# The canonical google/fonts path for a family, when the layout differs.
PATH_OVERRIDES = {
    "source-sans-3": "ofl/sourcesans3",
    "open-sans": "ofl/open Sans/OpenSans%5Bwdth,wght%5D.ttf",
    "ibm-plex-sans": "ofl/ibmplexsans",
    "jetbrains-mono": "ofl/jetbrainsmono",
    "fira-sans": "ofl/firasans",
    "noto-sans": "ofl/notosans",
}

CATALOG = {
    # name: (repo dir, weights to instance, default style note)
    "roboto":        ("apache/roboto", [300, 400, 500, 700, 900], "grotesque"),
    "inter":         ("ofl/inter", [300, 400, 500, 600, 700, 800], "grotesque"),
    "oswald":        ("ofl/oswald", [300, 400, 500, 600, 700], "condensed"),
    "montserrat":    ("ofl/montserrat", [300, 400, 500, 600, 700, 800], "geometric"),
    "source-sans-3": ("ofl/sourcesans3", [300, 400, 500, 600, 700], "humanist"),
    "lato":          ("ofl/lato", [300, 400, 700, 900], "humanist"),
    "open-sans":     ("apache/opensans", [300, 400, 600, 700], "humanist"),
    "poppins":       ("ofl/poppins", [300, 400, 500, 600, 700], "geometric"),
    "raleway":       ("ofl/raleway", [300, 400, 500, 600, 700], "geometric"),
    "work-sans":     ("ofl/worksans", [300, 400, 500, 600, 700], "grotesque"),
    "source-serif-4": ("ofl/sourceserif4", [300, 400, 600, 700], "serif"),
    "playfair-display": ("ofl/playfairdisplay", [400, 500, 700], "didone"),
    "merriweather":  ("ofl/merriweather", [300, 400, 700], "serif"),
    "jetbrains-mono": ("ofl/jetbrainsmono", [400, 500, 700], "mono"),
    "fira-code":     ("ofl/firacode", [400, 500, 700], "mono"),
    "ibm-plex-mono": ("ofl/ibmplexmono", [400, 500, 700], "mono"),
    "space-grotesk": ("ofl/spacegrotesk", [400, 500, 700], "grotesque"),
    "dm-sans":       ("ofl/dmsans", [400, 500, 700], "grotesque"),
    "manrope":       ("ofl/manrope", [400, 500, 600, 700], "grotesque"),
    "libre-baskerville": ("ofl/librebaskerville", [400, 700], "serif"),
    "besley":        ("ofl/besley", [400, 500, 600, 700, 800, 900], "serif"),
    "lexend":        ("ofl/lexend", [300, 400, 500, 600, 700], "geometric"),
}


def http_get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": "LayoutStudio/1.0"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    return data if binary else data.decode("utf-8", "replace")


TREE_CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".gf-tree.json")
TREE_URL = "https://api.github.com/repos/google/fonts/git/trees/main?recursive=1"


def load_tree():
    """The google/fonts file tree, cached locally so repeat runs are instant."""
    if os.path.exists(TREE_CACHE):
        try:
            import json
            with open(TREE_CACHE) as f:
                data = json.load(f)
            if data.get("paths"):
                return data["paths"]
        except Exception:
            pass
    raw = http_get(TREE_URL)
    import json
    data = json.loads(raw)
    paths = [x["path"] for x in data.get("tree", []) if x.get("type") == "blob"]
    try:
        with open(TREE_CACHE, "w") as f:
            json.dump({"paths": paths}, f)
    except Exception:
        pass
    return paths


def norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def find_font_file(slug, want_italic=False):
    """Locate a variable TTF for a family by matching family names in the tree."""
    paths = load_tree()
    # Ignore test fixtures and non-family directories.
    paths = [p for p in paths if not p.startswith(("axisregistry/", "tests/", ".github/"))]
    target = norm(slug)
    best = None
    for p in paths:
        name = p.rsplit("/", 1)[-1]
        if not name.endswith(".ttf") or "[" not in name:
            continue
        if "wght" not in name:
            continue
        stem = name.split("[")[0]
        flat = norm(stem)
        italic = flat.endswith("italic") or "-italic" in name.lower()
        if want_italic != italic:
            continue
        # Roman: the stem is the family. Italic: the family plus an "Italic"
        # suffix, with or without a separator.
        if italic:
            base = flat[: -len("italic")] if flat.endswith("italic") else flat
            base = base.rstrip("-_ ")
            if base != target:
                continue
        elif norm(stem) != target and norm(stem.replace("-", "")) != target:
            continue
        # Prefer the canonical license directory over mirrors/tests.
        score = 0 if p.startswith(("ofl/", "apache/", "ufl/")) else 1
        if best is None or score < best[0]:
            best = (score, p)
    if best is None:
        return None, None
    path = best[1]
    url = f"{GH}/{urllib.parse.quote(path)}"
    try:
        data = http_get(url, binary=True)
    except Exception:
        return None, None
    if data[:4] not in (b"\x00\x01\x00\x00", b"OTTO", b"true", b"ttcf"):
        return None, None
    return io.BytesIO(data), path


def family_name(font):
    n = font["name"]
    return n.getDebugName(16) or n.getDebugName(1) or "Unknown"


def instance_font(font, weight):
    """Freeze the wght axis at `weight` (and ital if present)."""
    if "fvar" not in font:
        return font
    axes = font["fvar"].axes
    axis = next((a for a in axes if a.axisTag == "wght"), None)
    if axis is None:
        return font
    coords = {a.axisTag: a.defaultValue for a in axes}
    coords["wght"] = min(max(weight, axis.minValue), axis.maxValue)
    try:
        return instancer.instantiateVariableFont(font, coords, inplace=False, updateFontNames=False)
    except Exception as e:
        print(f"    instancing at {weight} failed: {e}")
        return font


def subset(font, ranges):
    opts = Options()
    opts.layout_features = ["*"]          # keep kerning, ligatures, OpenType features
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    opts.recalc_bounds = True
    opts.drop_tables += ["DSIG"]
    sub = Subsetter(options=opts)
    uni = set()
    for r in ranges:
        for m in re.finditer(r"U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?", r):
            a = int(m.group(1), 16)
            b = int(m.group(2), 16) if m.group(2) else a
            uni.update(range(a, b + 1))
    sub.populate(unicodes=list(uni))
    sub.subset(font)
    return font


def style_suffix(weight, italic):
    base = {300: "Light", 400: "Regular", 500: "Medium", 600: "SemiBold",
            700: "Bold", 800: "ExtraBold", 900: "Black"}.get(weight, str(weight))
    return base + ("Italic" if italic else "")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("fonts", nargs="*", help="family slugs, e.g. roboto inter")
    ap.add_argument("--all-popular", action="store_true")
    ap.add_argument("--list", action="store_true")
    args = ap.parse_args()

    if args.list:
        for k, (_, weights, kind) in CATALOG.items():
            print(f"{k:22s} {kind:10s} weights {weights}")
        return
    slugs = args.fonts or (list(CATALOG) if args.all_popular else [])
    if not slugs:
        ap.print_help()
        return

    os.makedirs(SRC_DIR, exist_ok=True)
    os.makedirs(WEB_DIR, exist_ok=True)
    registry = {}
    total_before = total_after = 0

    for slug in slugs:
        print(f"\n── {slug} ──")
        entry = CATALOG.get(slug)
        weights = entry[1] if entry else [400, 700]
        buf, fname = find_font_file(slug)
        if buf is None:
            print(f"  could not locate a variable TTF for {slug}")
            continue
        print(f"  source: {fname}")
        font = TTFont(buf)
        fam = family_name(font)
        print(f"  family: {fam}")
        # This script instances and subsets fonts, which makes the output a "Modified Version" under the
        # SIL OFL; a Modified Version may not use a Reserved Font Name. Refuse those families.
        notice = " ".join((font["name"].getDebugName(i) or "") for i in (0, 13))
        if "reserved font name" in notice.lower():
            print(f"  SKIPPED: {fam} declares a Reserved Font Name, so a modified (instanced/subset) copy can't carry its name.")
            continue
        # Roman faces first.
        written = []
        for w in weights:
            written.append((write_instance(font, fam, w, False), w, False))
        # Italic companion: a separate source file when the family ships one,
        # otherwise an `ital` axis on the same file.
        ital_buf, ital_name = find_font_file(slug, want_italic=True)
        if ital_buf is not None:
            ital_font = TTFont(ital_buf)
            print(f"  italic source: {ital_name}")
            for w in weights:
                written.append((write_instance(ital_font, fam, w, True), w, True))
        elif "fvar" in font and any(a.axisTag == "ital" for a in font["fvar"].axes):
            for w in weights:
                written.append((write_instance(font, fam, w, True, ital_axis=True), w, True))

        entry_out = registry.setdefault(fam, {"weights": [], "slugs": [], "files": {}, "italic": False})
        if slug not in entry_out["slugs"]:
            entry_out["slugs"].append(slug)
        for stem, w, italic in written:
            if not stem:
                continue
            entry_out["files"][stem] = {"weight": w, "style": "italic" if italic else "normal"}
            entry_out["weights"] = sorted(set(entry_out["weights"] + [w]))
            if italic:
                entry_out["italic"] = True
            print(f"  {(style_suffix(w, italic)):16s} {os.path.getsize(os.path.join(SRC_DIR, stem + '.otf'))/1024:6.1f} KB")



        manifest = os.path.join(ROOT, "vendor", "fonts", "manifest.json")
        existing = {}
        if os.path.exists(manifest):
            try:
                import json
                existing = __import__("json").load(open(manifest))
            except Exception:
                existing = {}
        for fam, info in registry.items():
            prev = existing.get(fam, {})
            prev_files = prev.get("files") or {}
            files = {**prev_files, **(info.get("files") or {})}
            existing[fam] = {
                "slugs": sorted(set((prev.get("slugs") or []) + ([info["slugs"]] if isinstance(info.get("slugs"), str) else info.get("slugs") or []))),
                "weights": sorted(set((prev.get("weights") or []) + (info.get("weights") or []))),
                "files": files,
            }
        import json
        with open(manifest, "w") as f:
            json.dump(existing, f, indent=2, sort_keys=True)
        print(f"\nwrote {manifest} ({len(existing)} families)")
        print(f"total: {total_after/1024:.0f} KB across {len(registry)} families")



def write_instance(font, fam, weight, italic, ital_axis=False):
    """Freeze one weight (and style) and write OTF + WOFF2. Returns the stem."""
    if ital_axis:
        axes = font["fvar"].axes
        coords = {a.axisTag: a.defaultValue for a in axes}
        coords["wght"] = min(max(weight, next(a for a in axes if a.axisTag == "wght").minValue),
                             next(a for a in axes if a.axisTag == "wght").maxValue)
        coords["ital"] = 1.0
        inst = instancer.instantiateVariableFont(font, coords, inplace=False, updateFontNames=False)
    else:
        inst = instance_font(font, weight)
        if italic:
            # No italic axis: nudge the slant so the face is distinguishable.
            try:
                from fontTools.ttLib.tables import _g_l_y_f  # noqa: F401
                post = inst["post"]
                post.italicAngle = -12.0
            except Exception:
                pass
    inst = subset(inst, LARGE_RANGES)
    stem = f"{fam.replace(' ', '')}-{style_suffix(weight, italic)}"
    src = os.path.join(SRC_DIR, stem + ".otf")
    web = os.path.join(WEB_DIR, stem + ".woff2")
    inst.save(src)
    inst.flavor = "woff2"
    inst.save(web)
    return stem

if __name__ == "__main__":
    main()