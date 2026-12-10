"""
font_compiler.validator
~~~~~~~~~~~~~~~~~~~~~~~
Validate a generated font file and report structural issues.
"""

from __future__ import annotations

import os
from typing import Any


# Tables that MUST be present in a valid TrueType font
_REQUIRED_TTF_TABLES = frozenset([
    "head", "hhea", "maxp", "OS/2", "name", "cmap", "post",
    "glyf", "loca", "hmtx",
])

# Tables that MUST be present in a valid CFF OpenType (.otf) font
_REQUIRED_OTF_TABLES = frozenset([
    "head", "hhea", "maxp", "OS/2", "name", "cmap", "post",
    "CFF ", "hmtx",
])

# Tables that SHOULD be present (non-fatal)
_RECOMMENDED_TABLES = frozenset(["gasp", "DSIG", "GPOS", "GSUB"])


def validate_font(font_path: str) -> dict:
    """Validate a generated font file.

    Parameters
    ----------
    font_path : str
        Path to the font file (.ttf, .otf, .woff2).

    Returns
    -------
    dict
        ``{"valid": bool, "errors": [...], "warnings": [...], "info": {...}}``
    """
    errors: list[str] = []
    warnings: list[str] = []
    info: dict[str, Any] = {}

    if not os.path.isfile(font_path):
        return {
            "valid": False,
            "errors": [f"File not found: {font_path}"],
            "warnings": [],
            "info": {},
        }

    try:
        from fontTools.ttLib import TTFont
        font = TTFont(font_path)
    except Exception as exc:
        return {
            "valid": False,
            "errors": [f"Failed to open font: {exc}"],
            "warnings": [],
            "info": {},
        }

    # ---- Table presence ------------------------------------------------
    tables_present = set(font.keys())
    info["tables"] = sorted(tables_present)

    required = _REQUIRED_OTF_TABLES if "CFF " in tables_present else _REQUIRED_TTF_TABLES
    missing_required = required - tables_present
    if missing_required:
        errors.append(f"Missing required tables: {sorted(missing_required)}")

    missing_recommended = _RECOMMENDED_TABLES - tables_present
    if missing_recommended:
        warnings.append(f"Missing recommended tables: {sorted(missing_recommended)}")

    # ---- Glyph count ---------------------------------------------------
    glyph_count = 0
    try:
        glyph_order = font.getGlyphOrder()
        glyph_count = len(glyph_order)
        info["glyphCount"] = glyph_count

        if ".notdef" not in glyph_order:
            errors.append(".notdef glyph is missing")

        if glyph_count < 2:
            warnings.append(f"Very low glyph count ({glyph_count}); expected at least .notdef + space")
    except Exception as exc:
        errors.append(f"Cannot read glyph order: {exc}")

    # ---- cmap coverage -------------------------------------------------
    try:
        cmap = font.getBestCmap()
        if cmap is None:
            errors.append("No usable cmap subtable found")
        else:
            cmap_size = len(cmap)
            info["cmapEntries"] = cmap_size

            if 0x20 not in cmap:
                warnings.append("Space character (U+0020) missing from cmap")

            # Check for basic Latin coverage
            basic_latin = set(range(0x20, 0x7F))
            covered = basic_latin & set(cmap.keys())
            info["basicLatinCoverage"] = f"{len(covered)}/{len(basic_latin)}"

            if len(covered) < 10:
                warnings.append(
                    f"Low Basic Latin coverage: {len(covered)}/{len(basic_latin)} characters mapped"
                )
    except Exception as exc:
        errors.append(f"Cannot read cmap: {exc}")

    # ---- Metrics sanity ------------------------------------------------
    try:
        head = font["head"]
        info["unitsPerEm"] = head.unitsPerEm
        if head.unitsPerEm < 16 or head.unitsPerEm > 16384:
            errors.append(f"unitsPerEm out of range: {head.unitsPerEm}")
    except Exception:
        pass

    try:
        hhea = font["hhea"]
        info["ascent"] = hhea.ascent
        info["descent"] = hhea.descent
    except Exception:
        pass

    # ---- File size info ------------------------------------------------
    try:
        info["fileSize"] = os.path.getsize(font_path)
    except Exception:
        pass

    font.close()

    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "warnings": warnings,
        "info": info,
    }
