"""
font_compiler.builder
~~~~~~~~~~~~~~~~~~~~~
Build valid TTF / OTF / WOFF2 fonts from a PFS project JSON structure using
fontTools.  This is the core compilation pipeline.
"""

from __future__ import annotations

import math
import os
import time
from typing import Any

from fontTools import ttLib
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPointPen
from fontTools.pens.pointPen import PointToSegmentPen
from fontTools.ttLib.tables._c_m_a_p import cmap_format_4, cmap_format_12
from fontTools.misc.psCharStrings import T2CharString

# ---------------------------------------------------------------------------
# Public API
# ---------------------------------------------------------------------------

def build_font(
    project_data: dict,
    output_dir: str,
    formats: list[str] | None = None,
) -> dict:
    """Build font file(s) from a PFS project dict.

    Parameters
    ----------
    project_data : dict
        A PFS project structure with keys: metadata, metrics, glyphs,
        kerningPairs (all optional with sane defaults).
    output_dir : str
        Directory to write generated font files into.
    formats : list[str], optional
        Target formats – any subset of ``["ttf", "otf", "woff2"]``.
        Defaults to ``["ttf"]``.

    Returns
    -------
    dict
        ``{"status": "ok", "outputs": {"ttf": "<path>", ...}, "validation": {...}}``
    """
    if formats is None:
        formats = ["ttf"]
    formats = [f.lower().strip() for f in formats]

    os.makedirs(output_dir, exist_ok=True)

    metadata = project_data.get("metadata", {})
    metrics  = project_data.get("metrics", {})
    raw_glyphs = project_data.get("glyphs", {})
    glyphs = list(raw_glyphs.values()) if isinstance(raw_glyphs, dict) else list(raw_glyphs)
    raw_kerning = project_data.get("kerningPairs", {})
    if isinstance(raw_kerning, dict):
        kerning = [
            {"left": k.split(",")[0].strip(), "right": k.split(",")[1].strip(), "value": v}
            for k, v in raw_kerning.items()
            if "," in k
        ]
    else:
        kerning = list(raw_kerning)

    family_name = metadata.get("family", metadata.get("familyName", "Untitled"))
    style_name  = metadata.get("style", metadata.get("styleName", "Regular"))

    upm           = int(metrics.get("unitsPerEm", 1000))
    ascender      = int(metrics.get("ascender", 800))
    descender     = int(metrics.get("descender", -200))
    line_gap      = int(metrics.get("lineGap", 0))
    cap_height    = int(metrics.get("capHeight", 700))
    x_height      = int(metrics.get("xHeight", 500))
    default_width = int(metrics.get("defaultWidth", upm // 2))

    style_dna = project_data.get("styleDNA", {})
    if not isinstance(style_dna, dict):
        style_dna = {}
    aspect_ratio = float(style_dna.get("aspectRatio", 0.72) or 0.72)
    auto_sb = max(25, round(upm * 0.06 * aspect_ratio))

    # --- build glyph order and mapping --------------------------------
    glyph_order: list[str] = [".notdef"]
    char_map: dict[int, str] = {}
    glyph_data_map: dict[str, dict] = {}

    # Always have .notdef
    glyph_data_map[".notdef"] = _notdef_glyph_data(upm, ascender)

    # Always have space
    has_space = False

    variant_map: dict[str, list[str]] = {}  # base_gname -> [alt1_gname, ...]
    ligature_defs: list[tuple[str, list[str]]] = []  # (liga_gname, [component_gnames])

    for g in glyphs:
        glyph_name = _glyph_name(g)
        if glyph_name == ".notdef":
            continue

        unicode_val = _glyph_unicode(g)

        if glyph_name not in glyph_data_map:
            glyph_order.append(glyph_name)

        glyph_data_map[glyph_name] = g

        if unicode_val is not None:
            char_map[unicode_val] = glyph_name
            if unicode_val == 0x20:
                has_space = True

        # Register glyph variants (e.g. A.alt1, A.alt2)
        variants = g.get("variants", []) if isinstance(g, dict) else []
        for idx, var in enumerate(variants, start=1):
            label = var.get("label") or f"alt{idx}"
            alt_name = f"{glyph_name}.{label}"
            if alt_name not in glyph_data_map:
                glyph_order.append(alt_name)
            glyph_data_map[alt_name] = {
                "name": alt_name,
                "contours": var.get("contours", []),
                "metrics": var.get("metrics", g.get("metrics", {})),
            }
            variant_map.setdefault(glyph_name, []).append(alt_name)

    # Register OpenType ligatures
    ot_config = project_data.get("opentype", {}) if isinstance(project_data.get("opentype"), dict) else {}
    for lig in ot_config.get("ligatures", []):
        seq = lig.get("sequence", "")
        if len(seq) < 2:
            continue
        comp_names = [char_map.get(ord(ch)) for ch in seq]
        if any(c is None for c in comp_names):
            continue
        liga_name = "_".join(c for c in comp_names if c is not None)
        if liga_name not in glyph_data_map:
            glyph_order.append(liga_name)
        glyph_data_map[liga_name] = {
            "name": liga_name,
            "contours": lig.get("contours", []),
            "advanceWidth": lig.get("advanceWidth", default_width),
        }
        ligature_defs.append((liga_name, [c for c in comp_names if c is not None]))

    if not has_space:
        space_name = "space"
        if space_name not in glyph_data_map:
            glyph_order.append(space_name)
        glyph_data_map[space_name] = {
            "name": "space",
            "unicode": 0x20,
            "advanceWidth": default_width,
            "contours": [],
        }
        char_map[0x20] = space_name

    # --- Create the TTFont -------------------------------------------
    fb = FontBuilder(upm, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(char_map)

    # Name table (Windows Font Viewer requires fullName, psName, uniqueFontIdentifier, version)
    full_name = f"{family_name} {style_name}".strip()
    ps_name = _safe_filename(f"{family_name}-{style_name}")
    version_str = f"Version {metadata.get('version', '0.1')}"
    name_values = {
        "familyName": family_name,
        "styleName": style_name,
        "uniqueFontIdentifier": f"{ps_name};{version_str}",
        "fullName": full_name,
        "version": version_str,
        "psName": ps_name,
    }
    fb.setupNameTable(name_values)

    # Draw glyphs
    glyph_table: dict[str, Any] = {}
    advances: dict[str, tuple[int, int]] = {}

    for gname in glyph_order:
        gdata = glyph_data_map.get(gname, {})
        gmetrics = gdata.get("metrics", {}) if isinstance(gdata.get("metrics"), dict) else {}
        contours = gdata.get("contours", [])
        commands = gdata.get("commands", contours)  # support both keys

        # Clean & normalize commands (also supports DualGlyph Point[][] contours)
        norm_cmds = _clean_commands(_normalise_commands(commands))

        if "advanceWidth" in gmetrics or "advanceWidth" in gdata:
            adv_w = int(gmetrics.get("advanceWidth", gdata.get("advanceWidth", default_width)))
            lsb = int(gmetrics.get("leftSideBearing", 0))
        else:
            # Auto-sidebearings based on aspectRatio (e.g. DualGlyph with bbox)
            bbox = gdata.get("bbox")
            min_x, max_x = _commands_x_bounds(norm_cmds, bbox)
            if min_x is not None and max_x is not None:
                shift_x = auto_sb - round(min_x)
                if shift_x != 0:
                    norm_cmds = _shift_commands_x(norm_cmds, shift_x)
                lsb = auto_sb
                adv_w = max(auto_sb * 2, round(max_x - min_x) + auto_sb * 2)
            else:
                adv_w = default_width
                lsb = 0

        glyph_data_map[gname]["_norm_cmds"] = norm_cmds

        pen = TTGlyphPointPen(None)
        _draw_normalised_commands_to_pen(norm_cmds, pen)

        try:
            glyph_table[gname] = pen.glyph()
        except Exception:
            # Empty glyph fallback
            pen2 = TTGlyphPointPen(None)
            pen2.beginPath()
            pen2.endPath()
            glyph_table[gname] = pen2.glyph()

        advances[gname] = (adv_w, lsb)

    fb.setupGlyf(glyph_table)
    fb.setupHorizontalMetrics(advances)

    # Horizontal header
    fb.setupHorizontalHeader(
        ascent=ascender,
        descent=descender,
        lineGap=line_gap,
    )

    # OS/2
    fb.setupOS2(
        sTypoAscender=ascender,
        sTypoDescender=descender,
        sTypoLineGap=line_gap,
        usWinAscent=ascender,
        usWinDescent=abs(descender),
        sxHeight=x_height,
        sCapHeight=cap_height,
        ulUnicodeRange1=1,     # Basic Latin
        ulCodePageRange1=1,    # Latin 1 (CP1252)
        achVendID="PFSD",
        fsType=0,  # installable embedding
    )

    # Post table
    fb.setupPost(isFixedPitch=0)

    # Head table timestamps using Mac 1904 epoch
    from fontTools.misc.timeTools import timestampNow
    now_mac = timestampNow()
    fb.font["head"].created = now_mac
    fb.font["head"].modified = now_mac

    # --- Kerning (GPOS) -----------------------------------------------
    if kerning:
        _add_kerning(fb.font, kerning, char_map, glyph_data_map)

    # --- OpenType Features (GSUB: salt, calt, liga) -------------------
    if variant_map or ligature_defs:
        _add_opentype_features(fb.font, variant_map, ligature_defs, ot_config)

    # --- Export ---------------------------------------------------------
    outputs: dict[str, str] = {}
    base = _safe_filename(family_name + "-" + style_name)

    if "ttf" in formats:
        p = os.path.join(output_dir, base + ".ttf")
        fb.font.save(p)
        outputs["ttf"] = p

    if "woff" in formats:
        p = os.path.join(output_dir, base + ".woff")
        fb.font.flavor = "woff"
        fb.font.save(p)
        fb.font.flavor = None
        outputs["woff"] = p

    if "woff2" in formats:
        p = os.path.join(output_dir, base + ".woff2")
        fb.font.flavor = "woff2"
        fb.font.save(p)
        fb.font.flavor = None  # reset for further saves
        outputs["woff2"] = p

    if "otf" in formats:
        p = os.path.join(output_dir, base + ".otf")
        _build_cff_otf(
            out_path=p,
            upm=upm,
            glyph_order=glyph_order,
            char_map=char_map,
            glyph_data_map=glyph_data_map,
            advances=advances,
            name_values=name_values,
            ps_name=ps_name,
            family_name=family_name,
            full_name=full_name,
            ascender=ascender,
            descender=descender,
            line_gap=line_gap,
            cap_height=cap_height,
            x_height=x_height,
            now_mac=now_mac,
            kerning=kerning,
            variant_map=variant_map,
            ligature_defs=ligature_defs,
            ot_config=ot_config,
        )
        outputs["otf"] = p

    if "svg" in formats:
        p = os.path.join(output_dir, base + ".svg")
        _export_svg_font(fb.font, p, family_name, upm, ascender, descender)
        outputs["svg"] = p

    # --- Validate primary output --------------------------------------
    from font_compiler.validator import validate_font

    primary = outputs.get("ttf") or next(iter(outputs.values()), None)
    validation = {}
    if primary:
        validation = validate_font(primary)

    return {
        "status": "ok",
        "outputs": outputs,
        "validation": validation,
    }


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------

def _add_opentype_features(
    font: ttLib.TTFont,
    variant_map: dict[str, list[str]],
    ligature_defs: list[tuple[str, list[str]]],
    ot_config: dict,
) -> None:
    """Compile GSUB OpenType features (salt, ss01, calt, liga) via fontTools.feaLib."""
    from fontTools.feaLib.builder import addOpenTypeFeaturesFromString

    enable_salt = ot_config.get("enableStylisticAlternates", True)
    enable_calt = ot_config.get("enableContextualAlternates", True)
    enable_liga = ot_config.get("enableLigatures", True)

    fea_lines: list[str] = ["languagesystem DFLT dflt;", "languagesystem latn dflt;"]

    if enable_salt and variant_map:
        fea_lines.append("feature salt {")
        for base, alts in variant_map.items():
            if len(alts) == 1:
                fea_lines.append(f"  sub {base} by {alts[0]};")
            elif len(alts) > 1:
                fea_lines.append(f"  sub {base} from [{' '.join(alts)}];")
        fea_lines.append("} salt;")

        fea_lines.append("feature ss01 {")
        for base, alts in variant_map.items():
            if alts:
                fea_lines.append(f"  sub {base} by {alts[0]};")
        fea_lines.append("} ss01;")

    if enable_calt and variant_map:
        fea_lines.append("feature calt {")
        for base, alts in variant_map.items():
            if alts:
                fea_lines.append(f"  sub {base} {base}' by {alts[0]};")
        fea_lines.append("} calt;")

    if enable_liga and ligature_defs:
        fea_lines.append("feature liga {")
        for liga_name, comps in ligature_defs:
            fea_lines.append(f"  sub {' '.join(comps)} by {liga_name};")
        fea_lines.append("} liga;")

    if len(fea_lines) > 2:
        addOpenTypeFeaturesFromString(font, "\n".join(fea_lines))


def _export_svg_font(
    font: ttLib.TTFont,
    out_path: str,
    family_name: str,
    upm: int,
    ascender: int,
    descender: int,
) -> None:
    """Export an SVG <font> document with <glyph> path data for all mapped glyphs."""
    from xml.sax.saxutils import escape
    from fontTools.pens.svgPathPen import SVGPathPen

    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap() or {}
    rev_cmap: dict[str, int] = {}
    for code, gname in cmap.items():
        rev_cmap.setdefault(gname, code)

    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<svg xmlns="http://www.w3.org/2000/svg">',
        "  <defs>",
        f'    <font id="{escape(family_name)}" horiz-adv-x="{upm // 2}">',
        f'      <font-face font-family="{escape(family_name)}" units-per-em="{upm}" ascent="{ascender}" descent="{descender}" />',
    ]

    for gname in font.getGlyphOrder():
        if gname == ".notdef":
            continue
        glyph = glyph_set[gname]
        pen = SVGPathPen(glyph_set)
        glyph.draw(pen)
        d = pen.getCommands()
        adv = int(getattr(glyph, "width", upm // 2))
        code = rev_cmap.get(gname)
        unicode_attr = f' unicode="&#x{code:X};"' if code is not None else ""
        lines.append(
            f'      <glyph glyph-name="{escape(gname)}"{unicode_attr} horiz-adv-x="{adv}" d="{escape(d)}" />'
        )

    lines.extend(["    </font>", "  </defs>", "</svg>", ""])
    with open(out_path, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))


def _notdef_glyph_data(upm: int, ascender: int) -> dict:
    """Return a minimal .notdef rectangle glyph data dict."""
    w = upm // 2
    h = ascender
    # Counter-clockwise rectangle (TTF convention for outer contour)
    return {
        "name": ".notdef",
        "advanceWidth": w,
        "contours": [
            {"type": "M", "x": 50, "y": 0},
            {"type": "L", "x": w - 50, "y": 0},
            {"type": "L", "x": w - 50, "y": h},
            {"type": "L", "x": 50, "y": h},
            {"type": "Z"},
        ],
    }


def _glyph_name(g: dict) -> str:
    """Derive a glyph name from glyph data."""
    if "name" in g and g["name"]:
        return str(g["name"])
    uv = _glyph_unicode(g)
    if uv is not None:
        try:
            from fontTools.agl import UV2AGL
            return UV2AGL.get(uv, f"uni{uv:04X}")
        except Exception:
            return f"uni{uv:04X}"
    return f"glyph{id(g)}"


def _glyph_unicode(g: dict) -> int | None:
    """Extract unicode code point from glyph data."""
    uv = g.get("unicode")
    if uv is None:
        cp = g.get("codePoint") or g.get("character") or g.get("char")
        if isinstance(cp, str) and len(cp) == 1:
            return ord(cp)
        if isinstance(cp, int):
            return cp
        return None
    if isinstance(uv, int):
        return uv
    if isinstance(uv, str):
        if uv.startswith("0x") or uv.startswith("0X"):
            return int(uv, 16)
        if uv.startswith("U+") or uv.startswith("u+"):
            return int(uv[2:], 16)
        if uv.isdigit():
            return int(uv)
        if len(uv) == 1:
            return ord(uv)
    return None


def _draw_commands_to_point_pen(commands, pen) -> None:
    """Convert a list of BezierCommand dicts to PointPen calls.

    BezierCommand format::

        {"type": "M", "x": 0, "y": 0}        – moveTo (starts contour)
        {"type": "L", "x": 100, "y": 0}      – lineTo
        {"type": "C", "x1":…, "y1":…,         – cubic curveTo
                      "x2":…, "y2":…,
                      "x":…,  "y":…}
        {"type": "Q", "x1":…, "y1":…,         – quadratic curveTo
                      "x":…,  "y":…}
        {"type": "Z"}                          – closePath

    Commands may also come as flat arrays of arrays:
        [["M", 0, 0], ["L", 100, 0], ["Z"]]

    Or as a list of contour objects:
        [{"points": [{"x":…, "y":…, "onCurve": true}, ...]}]
    """
    if not commands:
        return

    # --- Normalise to list-of-dicts form --------------------------------
    normalised = _clean_commands(_normalise_commands(commands))
    _draw_normalised_commands_to_pen(normalised, pen)


def _draw_normalised_commands_to_pen(normalised: list[dict], pen) -> None:
    """Draw already-normalised and cleaned BezierCommand dicts to a PointPen."""
    if not normalised:
        return

    in_contour = False
    pending_off_curves: list[tuple[float, float]] = []

    for cmd in normalised:
        t = cmd.get("type", "").upper()

        if t == "M":
            if in_contour:
                # Close previous contour if Z was missing
                _flush_off_curves(pen, pending_off_curves)
                pen.endPath()
            pen.beginPath()
            in_contour = True
            pending_off_curves.clear()
            pen.addPoint((cmd["x"], cmd["y"]), segmentType="line")

        elif t == "L":
            if not in_contour:
                pen.beginPath()
                in_contour = True
            _flush_off_curves(pen, pending_off_curves)
            pen.addPoint((cmd["x"], cmd["y"]), segmentType="line")

        elif t == "Q":
            # Quadratic: one off-curve control point then on-curve end
            if not in_contour:
                pen.beginPath()
                in_contour = True
            _flush_off_curves(pen, pending_off_curves)
            pen.addPoint((cmd["x1"], cmd["y1"]), segmentType=None)  # off-curve
            pen.addPoint((cmd["x"], cmd["y"]), segmentType="qcurve")

        elif t == "C":
            # Cubic bezier – we convert to quadratic approximation for TTF
            if not in_contour:
                pen.beginPath()
                in_contour = True
            _flush_off_curves(pen, pending_off_curves)
            # For TTF we approximate: add the cubic's two control points
            # as off-curve points and mark end as qcurve.
            # A proper cubic→quadratic conversion would use cu2qu, but
            # for typical font glyphs a simple midpoint approximation is
            # sufficient and keeps the code dependency-light.
            _cubic_to_quadratic_points(
                pen,
                cmd.get("x0", 0), cmd.get("y0", 0),
                cmd["x1"], cmd["y1"],
                cmd["x2"], cmd["y2"],
                cmd["x"], cmd["y"],
            )

        elif t == "Z":
            if in_contour:
                _flush_off_curves(pen, pending_off_curves)
                pen.endPath()
                in_contour = False

    if in_contour:
        _flush_off_curves(pen, pending_off_curves)
        pen.endPath()


def _flush_off_curves(pen, pending: list) -> None:
    for pt in pending:
        pen.addPoint(pt, segmentType=None)
    pending.clear()


try:
    from fontTools.cu2qu import curve_to_quadratic as _cu2qu_curve
except Exception:
    _cu2qu_curve = None


def _cubic_to_quadratic_points(pen, x0, y0, x1, y1, x2, y2, x3, y3, max_err: float = 1.5) -> None:
    """Convert a single cubic Bézier to quadratic segments using fontTools.cu2qu
    within an explicit error tolerance, falling back to De Casteljau subdivision.
    """
    if _cu2qu_curve is not None:
        pts = _cu2qu_curve((x0, y0), (x1, y1), (x2, y2), (x3, y3), max_err)
        # pts is [p0, q1, ..., pn] where the last point is on-curve and intermediate
        # points are off-curve (TrueType implied on-curve midpoints).
        for qx, qy in pts[1:-1]:
            pen.addPoint((round(qx), round(qy)), segmentType=None)
        ex, ey = pts[-1]
        pen.addPoint((round(ex), round(ey)), segmentType="qcurve")
        return

    ex_vec = x3 - 3 * x2 + 3 * x1 - x0
    ey_vec = y3 - 3 * y2 + 3 * y1 - y0
    if math.hypot(ex_vec, ey_vec) / 18.0 <= max_err:
        qx = (3 * (x1 + x2) - (x0 + x3)) * 0.25
        qy = (3 * (y1 + y2) - (y0 + y3)) * 0.25
        pen.addPoint((round(qx), round(qy)), segmentType=None)
        pen.addPoint((round(x3), round(y3)), segmentType="qcurve")
    else:
        m01x = (x0 + x1) / 2;  m01y = (y0 + y1) / 2
        m12x = (x1 + x2) / 2;  m12y = (y1 + y2) / 2
        m23x = (x2 + x3) / 2;  m23y = (y2 + y3) / 2
        m012x = (m01x + m12x) / 2; m012y = (m01y + m12y) / 2
        m123x = (m12x + m23x) / 2; m123y = (m12y + m23y) / 2
        mx = (m012x + m123x) / 2;  my = (m012y + m123y) / 2

        _cubic_to_quadratic_points(pen, x0, y0, m01x, m01y, m012x, m012y, mx, my, max_err)
        _cubic_to_quadratic_points(pen, mx, my, m123x, m123y, m23x, m23y, x3, y3, max_err)


def _convert_values_cmd(item: dict) -> dict:
    """Convert {'type': ..., 'values': [...]} into {'type': ..., 'x': ..., 'y': ...}."""
    if "values" not in item:
        return item
    t = str(item.get("type", "")).upper()
    vals = item.get("values", [])
    cmd: dict[str, Any] = {"type": t}
    if t in ("M", "L") and len(vals) >= 2:
        cmd["x"] = round(float(vals[0]))
        cmd["y"] = round(float(vals[1]))
    elif t == "Q" and len(vals) >= 4:
        cmd["x1"] = round(float(vals[0]))
        cmd["y1"] = round(float(vals[1]))
        cmd["x"] = round(float(vals[2]))
        cmd["y"] = round(float(vals[3]))
    elif t == "C" and len(vals) >= 6:
        cmd["x1"] = round(float(vals[0]))
        cmd["y1"] = round(float(vals[1]))
        cmd["x2"] = round(float(vals[2]))
        cmd["y2"] = round(float(vals[3]))
        cmd["x"] = round(float(vals[4]))
        cmd["y"] = round(float(vals[5]))
    return cmd


def _normalise_commands(raw) -> list[dict]:
    """Accept diverse command formats and return list of dicts."""
    if not raw:
        return []

    # List of VectorContour objects: [{"id": ..., "closed": ..., "commands": [...]}]
    if isinstance(raw[0], dict) and "commands" in raw[0]:
        result: list[dict] = []
        for contour in raw:
            cmds = contour.get("commands", [])
            converted = [_convert_values_cmd(c) if isinstance(c, dict) else c for c in cmds]
            result.extend(_normalise_commands(converted))
            if contour.get("closed", True) and converted:
                last = converted[-1]
                if isinstance(last, dict) and str(last.get("type", "")).upper() != "Z":
                    result.append({"type": "Z"})
        return result

    # Already list of dicts with 'type' key (supporting both x/y and values[])
    if isinstance(raw[0], dict) and "type" in raw[0]:
        return [_convert_values_cmd(c) if isinstance(c, dict) else c for c in raw]

    # DualGlyph.contours format: [[{"x": ..., "y": ...}, ...], ...]
    if isinstance(raw[0], (list, tuple)) and raw[0] and isinstance(raw[0][0], dict) and "x" in raw[0][0]:
        result: list[dict] = []
        for ring in raw:
            if not isinstance(ring, (list, tuple)) or len(ring) < 3:
                continue
            first = ring[0]
            result.append({"type": "M", "x": round(float(first["x"])), "y": round(float(first["y"]))})
            for pt in ring[1:]:
                if isinstance(pt, dict) and "x" in pt and "y" in pt:
                    result.append({"type": "L", "x": round(float(pt["x"])), "y": round(float(pt["y"]))})
            result.append({"type": "Z"})
        return result

    # List of arrays: [["M", 0, 0], ...]
    if isinstance(raw[0], (list, tuple)):
        result = []
        for item in raw:
            if not item:
                continue
            if isinstance(item, (list, tuple)):
                cmd: dict[str, Any] = {"type": str(item[0]).upper()}
                if cmd["type"] in ("M", "L") and len(item) >= 3:
                    cmd["x"] = float(item[1])
                    cmd["y"] = float(item[2])
                elif cmd["type"] == "Q" and len(item) >= 5:
                    cmd["x1"] = float(item[1]); cmd["y1"] = float(item[2])
                    cmd["x"]  = float(item[3]); cmd["y"]  = float(item[4])
                elif cmd["type"] == "C" and len(item) >= 7:
                    cmd["x1"] = float(item[1]); cmd["y1"] = float(item[2])
                    cmd["x2"] = float(item[3]); cmd["y2"] = float(item[4])
                    cmd["x"]  = float(item[5]); cmd["y"]  = float(item[6])
                result.append(cmd)
            elif isinstance(item, dict):
                result.append(item)
        return result

    # Contour objects: [{"points": [{"x":…, "y":…, "onCurve": True}, ...]}]
    if isinstance(raw[0], dict) and "points" in raw[0]:
        result = []
        for contour in raw:
            pts = contour.get("points", [])
            if not pts:
                continue
            first = pts[0]
            result.append({"type": "M", "x": first["x"], "y": first["y"]})
            for pt in pts[1:]:
                on = pt.get("onCurve", True)
                if on:
                    result.append({"type": "L", "x": pt["x"], "y": pt["y"]})
                else:
                    # Off-curve: peek ahead for the on-curve end
                    result.append({"type": "L", "x": pt["x"], "y": pt["y"]})
            result.append({"type": "Z"})
        return result

    return []


def _add_kerning(font: ttLib.TTFont, pairs: list[dict], char_map: dict, glyph_data: dict) -> None:
    """Add GPOS kerning to the font from PFS kerning pairs."""
    kern_pairs: dict[tuple[str, str], int] = {}

    for pair in pairs:
        left = pair.get("left", pair.get("first", ""))
        right = pair.get("right", pair.get("second", ""))
        value = int(pair.get("value", pair.get("kerning", 0)))

        # Resolve character to glyph name
        left_name = _resolve_glyph_name(left, char_map, glyph_data)
        right_name = _resolve_glyph_name(right, char_map, glyph_data)

        if left_name and right_name and value != 0:
            kern_pairs[(left_name, right_name)] = value

    if not kern_pairs:
        return

    # Build a kern table (simpler than GPOS for basic kerning)
    kern = ttLib.newTable("kern")
    kern.version = 0
    subtable = ttLib.tables._k_e_r_n.KernTable_format_0()
    subtable.version = 0
    subtable.coverage = 1  # horizontal kerning
    subtable.kernTable = kern_pairs
    kern.kernTables = [subtable]
    font["kern"] = kern


def _resolve_glyph_name(ref: str | int, char_map: dict, glyph_data: dict) -> str | None:
    """Resolve a glyph reference (name, character, codepoint) to a glyph name."""
    if isinstance(ref, int):
        return char_map.get(ref)
    if isinstance(ref, str):
        if ref in glyph_data:
            return ref
        if len(ref) == 1:
            return char_map.get(ord(ref))
        if ref.startswith("U+") or ref.startswith("u+"):
            try:
                return char_map.get(int(ref[2:], 16))
            except ValueError:
                pass
    return None


def _font_timestamp() -> int:
    """Seconds since 1904-01-01 (Mac epoch used by TrueType)."""
    # fontTools handles this internally; return 0 to let it default
    return 0


def _safe_filename(name: str) -> str:
    """Sanitise a string for use as a filename."""
    return "".join(c if c.isalnum() or c in "-_ " else "_" for c in name).strip().replace(" ", "-")


def _clean_commands(cmds: list[dict]) -> list[dict]:
    """Remove overlapping points and zero-length line segments from commands."""
    if not cmds:
        return []
    cleaned: list[dict] = []
    contour_start: tuple[int, int] | None = None
    cursor: tuple[int, int] | None = None

    for cmd in cmds:
        t = str(cmd.get("type", "")).upper()
        if t == "M":
            x = round(float(cmd.get("x", 0)))
            y = round(float(cmd.get("y", 0)))
            contour_start = (x, y)
            cursor = (x, y)
            cleaned.append({"type": "M", "x": x, "y": y})
        elif t == "L":
            x = round(float(cmd.get("x", 0)))
            y = round(float(cmd.get("y", 0)))
            if cursor is not None and (x, y) == cursor:
                continue  # zero-length segment
            cursor = (x, y)
            cleaned.append({"type": "L", "x": x, "y": y})
        elif t in ("Q", "C"):
            new_cmd = dict(cmd)
            new_cmd["x"] = round(float(cmd.get("x", 0)))
            new_cmd["y"] = round(float(cmd.get("y", 0)))
            if cursor is not None:
                new_cmd["x0"] = cursor[0]
                new_cmd["y0"] = cursor[1]
            cursor = (new_cmd["x"], new_cmd["y"])
            cleaned.append(new_cmd)
        elif t == "Z":
            if (
                cleaned
                and cleaned[-1].get("type") == "L"
                and contour_start is not None
                and cursor == contour_start
            ):
                cleaned.pop()  # drop redundant closing segment to start point
            cleaned.append({"type": "Z"})
            cursor = None
            contour_start = None

    return cleaned


def _commands_x_bounds(cmds: list[dict], bbox: dict | None = None) -> tuple[float | None, float | None]:
    """Return (min_x, max_x) from bbox or normalised commands."""
    if isinstance(bbox, dict) and "minX" in bbox and "maxX" in bbox:
        mn = float(bbox["minX"])
        mx = float(bbox["maxX"])
        if mx >= mn:
            return mn, mx

    xs: list[float] = []
    for cmd in cmds:
        for key in ("x", "x1", "x2"):
            if key in cmd:
                xs.append(float(cmd[key]))
    if not xs:
        return None, None
    return min(xs), max(xs)


def _shift_commands_x(cmds: list[dict], dx: int) -> list[dict]:
    """Shift all X coordinates in normalised commands by `dx`."""
    shifted: list[dict] = []
    for cmd in cmds:
        c = dict(cmd)
        for key in ("x", "x0", "x1", "x2"):
            if key in c:
                c[key] = round(float(c[key]) + dx)
        shifted.append(c)
    return shifted


def _build_cff_otf(
    *,
    out_path: str,
    upm: int,
    glyph_order: list[str],
    char_map: dict[int, str],
    glyph_data_map: dict[str, dict],
    advances: dict[str, tuple[int, int]],
    name_values: dict[str, str],
    ps_name: str,
    family_name: str,
    full_name: str,
    ascender: int,
    descender: int,
    line_gap: int,
    cap_height: int,
    x_height: int,
    now_mac: int,
    kerning: list[dict],
    variant_map: dict[str, list[str]],
    ligature_defs: list[tuple[str, list[str]]],
    ot_config: dict,
) -> None:
    """Build a valid CFF-outlined OpenType (.otf) binary using T2CharStringPen."""
    from fontTools.pens.t2CharStringPen import T2CharStringPen

    fb = FontBuilder(upm, isTTF=False)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(char_map)
    fb.setupNameTable(name_values)

    charstrings: dict[str, T2CharString] = {}
    for gname in glyph_order:
        adv_w, _lsb = advances.get(gname, (upm // 2, 0))
        norm_cmds = glyph_data_map.get(gname, {}).get("_norm_cmds", [])
        pen = T2CharStringPen(adv_w, None)
        seg_pen = pen
        in_contour = False
        for cmd in norm_cmds:
            t = cmd.get("type", "").upper()
            if t == "M":
                if in_contour:
                    seg_pen.closePath()
                seg_pen.moveTo((cmd["x"], cmd["y"]))
                in_contour = True
            elif t == "L":
                if not in_contour:
                    seg_pen.moveTo((cmd["x"], cmd["y"]))
                    in_contour = True
                else:
                    seg_pen.lineTo((cmd["x"], cmd["y"]))
            elif t == "C":
                if not in_contour:
                    seg_pen.moveTo((cmd["x"], cmd["y"]))
                    in_contour = True
                else:
                    seg_pen.curveTo(
                        (cmd["x1"], cmd["y1"]),
                        (cmd["x2"], cmd["y2"]),
                        (cmd["x"], cmd["y"]),
                    )
            elif t == "Q":
                if not in_contour:
                    seg_pen.moveTo((cmd["x"], cmd["y"]))
                    in_contour = True
                else:
                    seg_pen.qCurveTo((cmd["x1"], cmd["y1"]), (cmd["x"], cmd["y"]))
            elif t == "Z":
                if in_contour:
                    seg_pen.closePath()
                    in_contour = False
        if in_contour:
            seg_pen.closePath()
        charstrings[gname] = pen.getCharString()

    fb.setupCFF(
        psName=ps_name,
        fontInfo={"FullName": full_name, "FamilyName": family_name},
        charStringsDict=charstrings,
        privateDict={"defaultWidthX": upm // 2, "nominalWidthX": 0},
    )
    fb.setupHorizontalMetrics(advances)
    fb.setupHorizontalHeader(ascent=ascender, descent=descender, lineGap=line_gap)
    fb.setupOS2(
        sTypoAscender=ascender,
        sTypoDescender=descender,
        sTypoLineGap=line_gap,
        usWinAscent=ascender,
        usWinDescent=abs(descender),
        sxHeight=x_height,
        sCapHeight=cap_height,
        ulUnicodeRange1=1,
        ulCodePageRange1=1,
        achVendID="PFSD",
        fsType=0,
    )
    fb.setupPost(isFixedPitch=0)
    fb.font["head"].created = now_mac
    fb.font["head"].modified = now_mac

    if kerning:
        _add_kerning(fb.font, kerning, char_map, glyph_data_map)
    if variant_map or ligature_defs:
        _add_opentype_features(fb.font, variant_map, ligature_defs, ot_config)

    fb.font.save(out_path)
