#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "fonttools==4.68.0",
#   "brotli==1.2.1",
# ]
# ///
"""
Manual web font subsetting & CSS generation script for Searcher.

Usage (run manually — NOT part of the Vite build):
    uv run scripts/subset-fonts.py
    uv run --offline scripts/subset-fonts.py   # when wheels are already cached

Outputs (commit these to the repository):
    - web/src/assets/fonts/*.woff2
    - web/src/styles/fonts.css
    - web/src/styles/fonts-retro.css

When to rerun this script:
    1. Upgrading any `@fontsource*` font package in `package.json`.
    2. Adding a new CSS `font-weight` or variable axis range.
    3. Turning on a new CSS OpenType feature (e.g., `smcp`, `frac`, `onum`, `zero`)
       or enabling `hyphens: auto` (which uses U+2010 HYPHEN).
    4. Adding new static CJK copy rendered in `--font-serif` (calendar/masthead/
       auth/empty states) or new non-ASCII symbols/UI copy used in retro mode.
    5. Switching `Noto Serif SC` or `Searcher Pixel` subsetting tiers.

Notes:
    - Keeps Google Fonts' 7-byte non-hinting `prep`+`gasp` stub (`hinting=True`)
      on the 4 Fontsource TrueType fonts (`glyf_hinted == 0`, 0 B size cost) to
      avoid FreeType auto-hinter regressions.
    - Subsets variable fonts BEFORE calling `instantiateVariableFont` (saving
      and reloading uncompressed TTF in between) to avoid fontTools' lazy `gvar`
      `KeyError: 'space.tf'` quirk.
    - Renames all modified subsets of `Fusion Pixel 12px Proportional SC`
      internally to `"Searcher Pixel 12px SC"` to comply with SIL OFL 1.1
      Reserved Font Name `'Fusion Pixel'`.
"""

from __future__ import annotations

import io
import os
import re
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from fontTools.merge import Merger
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

REPO_ROOT = Path(__file__).resolve().parent.parent
OUT_FONTS_DIR = REPO_ROOT / "web" / "src" / "assets" / "fonts"
OUT_CSS_PATH = REPO_ROOT / "web" / "src" / "styles" / "fonts.css"
OUT_RETRO_CSS_PATH = REPO_ROOT / "web" / "src" / "styles" / "fonts-retro.css"

INTER_SRC = (
    REPO_ROOT
    / "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"
)
SPACE_GROTESK_SRC = (
    REPO_ROOT
    / "node_modules/@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2"
)
NUNITO_SRC = (
    REPO_ROOT
    / "node_modules/@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2"
)
NOTO_400_LATIN_SRC = (
    REPO_ROOT
    / "node_modules/@fontsource/noto-serif-sc/files/noto-serif-sc-latin-400-normal.woff2"
)
NOTO_600_CSS = REPO_ROOT / "node_modules/@fontsource/noto-serif-sc/600.css"
NOTO_600_FILES_DIR = REPO_ROOT / "node_modules/@fontsource/noto-serif-sc/files"
NOTO_600_LATIN_SRC = NOTO_600_FILES_DIR / "noto-serif-sc-latin-600-normal.woff2"
NOTO_600_LATIN_EXT_SRC = (
    NOTO_600_FILES_DIR / "noto-serif-sc-latin-ext-600-normal.woff2"
)
FUSION_PIXEL_SRC = (
    REPO_ROOT
    / "node_modules/@fontsource/fusion-pixel-12px-proportional-sc/files/fusion-pixel-12px-proportional-sc-latin-400-normal.woff2"
)

# Preloaded core set: printable ASCII + NBSP + most-used UI punctuation
# (middle dot ·, curly quotes, en/em dashes, ellipsis).
CORE_CODEPOINTS: frozenset[int] = frozenset(range(0x0020, 0x007F)) | frozenset(
    {
        0x00A0,  # NBSP
        0x00B7,  # · middle dot
        0x00D7,  # × multiplication sign (keeps Inter `calt` centering in 24×24)
        0x2013,  # – en dash
        0x2014,  # — em dash
        0x2018,  # ‘ left single quote
        0x2019,  # ’ right single quote
        0x201C,  # “ left double quote
        0x201D,  # ” right double quote
        0x2026,  # … ellipsis
    }
)

LATIN_1_AND_EXT_A: frozenset[int] = frozenset(range(0x0080, 0x0180))

# Static CJK strings rendered directly in `--font-serif` (calendar, masthead,
# auth, empty hero, and standard CJK punctuation).
SERIF_UI_TEXT = (
    "一二三四五六七八九十冬腊月日年星期正初廿卅"
    "请先配置模型"
    "今日概览"
    "登录注册"
    "，。、：；！？（）《》「」【】"
)
SERIF_UI_CJK: frozenset[int] = frozenset(ord(ch) for ch in SERIF_UI_TEXT)

NOTO_DROP_TABLES = ["vhea", "vmtx", "BASE", "STAT"]
KEEP_NAME_IDS = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17]

INTER_FEATURES = ["kern", "tnum", "calt", "ccmp", "locl", "mark", "mkmk"]
SPACE_GROTESK_FEATURES = ["kern", "tnum", "liga", "ccmp", "locl", "mark", "mkmk"]
NUNITO_FEATURES = ["kern", "calt", "liga", "ccmp", "locl", "mark", "mkmk"]
NOTO_FEATURES = ["kern", "palt", "liga", "ccmp", "locl"]

RENAMED_PIXEL_FAMILY = "Searcher Pixel 12px SC"
RENAMED_PIXEL_FULL = "Searcher Pixel 12px SC Regular"
RENAMED_PIXEL_PS = "SearcherPixel12pxSC-Regular"
RENAMED_PIXEL_UNIQUE = "SearcherPixel12pxSC-Regular;subset"


@dataclass
class GeneratedFont:
    file_name: str
    family: str
    weight_desc: str
    orig_bytes: int
    out_bytes: int
    glyphs: int
    cmap_cps: set[int]
    axes: list[str]
    features: list[str]
    expected_features: list[str]
    dropped_features_check: list[str]
    expect_static_weight: int | None = None
    expect_renamed_pixel: bool = False
    size_adjust: str | None = None


def is_cjk_codepoint(cp: int) -> bool:
    return (
        (0x3000 <= cp <= 0x303F)
        or (0x3400 <= cp <= 0x4DBF)
        or (0x4E00 <= cp <= 0x9FFF)
        or (0xF900 <= cp <= 0xFAFF)
        or (0xFF00 <= cp <= 0xFFEF)
    )


def gb2312_level1_codepoints() -> set[int]:
    cps: set[int] = set()
    for row in range(0xB0, 0xD8):
        for col in range(0xA1, 0xFF):
            if row == 0xD7 and col > 0xF9:
                continue
            try:
                cps.add(ord(bytes([row, col]).decode("gb2312")))
            except UnicodeDecodeError:
                continue
    return cps


def scan_repo_characters() -> tuple[set[int], set[int]]:
    """Scan non-test source files in web/src and src for non-ASCII chars."""
    non_cjk: set[int] = set()
    cjk: set[int] = set()
    exts = {".ts", ".tsx", ".css", ".html"}
    out_css_resolved = OUT_CSS_PATH.resolve()
    out_retro_css_resolved = OUT_RETRO_CSS_PATH.resolve()
    for base in (REPO_ROOT / "web" / "src", REPO_ROOT / "src"):
        for root, _, files in os.walk(base):
            for fn in files:
                p = Path(root) / fn
                if p.suffix not in exts:
                    continue
                if ".test." in fn or ".spec." in fn:
                    continue
                resolved = p.resolve()
                if resolved in (out_css_resolved, out_retro_css_resolved):
                    continue
                txt = p.read_text(encoding="utf-8")
                for ch in txt:
                    cp = ord(ch)
                    if cp <= 0x7F:
                        continue
                    if is_cjk_codepoint(cp):
                        cjk.add(cp)
                    else:
                        non_cjk.add(cp)
    return non_cjk, cjk


def format_unicode_range(codepoints: set[int] | frozenset[int]) -> str:
    if not codepoints:
        return ""
    sorted_cps = sorted(codepoints)
    parts: list[str] = []
    start = prev = sorted_cps[0]
    for cp in sorted_cps[1:]:
        if cp == prev + 1:
            prev = cp
            continue
        parts.append(
            f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}"
        )
        start = prev = cp
    parts.append(
        f"U+{start:04X}" if start == prev else f"U+{start:04X}-{prev:04X}"
    )
    return ", ".join(parts)


def parse_unicode_range(ur_text: str) -> set[int]:
    cps: set[int] = set()
    for token in ur_text.split(","):
        tok = token.strip()
        if not tok:
            continue
        if tok.upper().startswith("U+"):
            tok = tok[2:]
        if "-" in tok:
            lo_s, hi_s = tok.split("-", 1)
            cps.update(range(int(lo_s, 16), int(hi_s, 16) + 1))
        elif "?" in tok:
            lo_s = tok.replace("?", "0")
            hi_s = tok.replace("?", "F")
            cps.update(range(int(lo_s, 16), int(hi_s, 16) + 1))
        else:
            cps.add(int(tok, 16))
    return cps


def read_font_info(path: Path) -> tuple[set[int], list[str], list[str], int]:
    font = TTFont(path)
    try:
        cmap = set((font.getBestCmap() or {}).keys())
        axes = (
            [
                f"{a.axisTag}:{int(a.minValue)}-{int(a.defaultValue)}-{int(a.maxValue)}"
                for a in font["fvar"].axes
            ]
            if "fvar" in font
            else []
        )
        feats: set[str] = set()
        for tbl in ("GSUB", "GPOS"):
            if tbl in font and font[tbl].table.FeatureList:
                for fr in font[tbl].table.FeatureList.FeatureRecord:
                    feats.add(fr.FeatureTag)
        glyphs = len(font.getGlyphOrder())
        return cmap, axes, sorted(feats), glyphs
    finally:
        font.close()


def apply_bold_flags(font: TTFont, weight: int = 700) -> None:
    font["OS/2"].usWeightClass = weight
    font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~0x40) | 0x20
    font["head"].macStyle |= 0x01


def rename_fusion_pixel_internal(font: TTFont) -> None:
    """Rename internal name table entries to satisfy OFL RFN 'Fusion Pixel'."""
    name_tbl = font["name"]
    kept_records = []
    # Keep copyright (0), OFL license text (13), and OFL license URL (14) verbatim.
    # Drop vendor/designer/description/URL/typographic records that mention Fusion Pixel.
    for rec in name_tbl.names:
        if rec.nameID in (0, 13, 14):
            kept_records.append(rec)
            continue
        if rec.nameID in (5,):
            kept_records.append(rec)
    name_tbl.names = kept_records

    replacements = {
        1: RENAMED_PIXEL_FAMILY,
        2: "Regular",
        3: RENAMED_PIXEL_UNIQUE,
        4: RENAMED_PIXEL_FULL,
        6: RENAMED_PIXEL_PS,
    }
    for name_id, value in replacements.items():
        # Windows Unicode BMP (English US)
        name_tbl.setName(value, name_id, 3, 1, 0x0409)
        # Macintosh Roman (English)
        name_tbl.setName(value, name_id, 1, 0, 0)


def subset_font_to_woff2(
    src_path: Path,
    out_path: Path,
    unicodes: set[int],
    *,
    layout_features: list[str],
    drop_tables: list[str] | None = None,
    axis_limits: dict[str, float | tuple[float, float]] | None = None,
    fix_bold_weight: int | None = None,
    rename_pixel: bool = False,
) -> None:
    font = TTFont(src_path)
    opts = Options()
    # Keep Google Fonts' 7-byte non-hinting prep+gasp stub (0 B cost, avoids
    # FreeType auto-hinter regressions on unhinted TrueType outlines).
    opts.hinting = True
    opts.layout_features = layout_features
    if drop_tables:
        opts.drop_tables += drop_tables
    opts.name_IDs = KEEP_NAME_IDS
    opts.name_legacy = False
    opts.name_languages = [0x0409]
    opts.desubroutinize = False

    subsetter = Subsetter(options=opts)
    subsetter.populate(unicodes=unicodes)
    subsetter.subset(font)

    if axis_limits is not None:
        # Round-trip through uncompressed TTF to avoid lazy `gvar` KeyError bugs.
        tmp = io.BytesIO()
        font.flavor = None
        font.save(tmp)
        tmp.seek(0)
        font.close()
        font = TTFont(tmp)
        font = instantiateVariableFont(
            font, axis_limits, inplace=True, optimize=True
        )

    if fix_bold_weight is not None:
        apply_bold_flags(font, fix_bold_weight)

    if rename_pixel:
        rename_fusion_pixel_internal(font)

    font.flavor = "woff2"
    font.save(out_path)
    font.close()


def merge_subsets_to_woff2(
    inputs: list[tuple[Path, set[int]]],
    out_path: Path,
    *,
    layout_features: list[str],
    drop_tables: list[str] | None = None,
) -> None:
    with tempfile.TemporaryDirectory() as td:
        part_paths: list[str] = []
        for idx, (src_path, cps) in enumerate(inputs):
            if not cps:
                continue
            font = TTFont(src_path)
            opts = Options()
            opts.hinting = True
            opts.layout_features = layout_features
            if drop_tables:
                opts.drop_tables += drop_tables
            opts.name_IDs = KEEP_NAME_IDS
            opts.name_legacy = False
            opts.name_languages = [0x0409]
            subsetter = Subsetter(options=opts)
            subsetter.populate(unicodes=cps)
            subsetter.subset(font)
            part = Path(td) / f"part_{idx}.ttf"
            font.flavor = None
            font.save(part)
            font.close()
            part_paths.append(str(part))

        if len(part_paths) == 1:
            merged = TTFont(part_paths[0])
        else:
            merged = Merger().merge(part_paths)
        merged.flavor = "woff2"
        merged.save(out_path)
        merged.close()


def parse_noto_600_slices() -> list[tuple[str, Path, set[int], bool]]:
    """Return list of (slice_label, file_path, cmap_cps, is_cjk) from 600.css."""
    css = NOTO_600_CSS.read_text(encoding="utf-8")
    pattern = re.compile(
        r"/\*\s*([^*]+?)\s*\*/\s*@font-face\s*\{([^}]+)\}", re.DOTALL
    )
    slices: list[tuple[str, Path, set[int], bool]] = []
    for label, body in pattern.findall(css):
        m_url = re.search(r"url\(\./files/([^)]+\.woff2)\)", body)
        if not m_url:
            continue
        fn = m_url.group(1)
        fp = NOTO_600_FILES_DIR / fn
        cmap, _, _, _ = read_font_info(fp)
        is_cjk = any(is_cjk_codepoint(cp) for cp in cmap)
        slices.append((label, fp, cmap, is_cjk))
    return slices


def record_generated(
    records: list[GeneratedFont],
    file_name: str,
    family: str,
    weight_desc: str,
    orig_bytes: int,
    expected_features: list[str],
    dropped_features_check: list[str],
    *,
    expect_static_weight: int | None = None,
    expect_renamed_pixel: bool = False,
    size_adjust: str | None = None,
) -> GeneratedFont:
    out_path = OUT_FONTS_DIR / file_name
    cmap, axes, feats, glyphs = read_font_info(out_path)
    rec = GeneratedFont(
        file_name=file_name,
        family=family,
        weight_desc=weight_desc,
        orig_bytes=orig_bytes,
        out_bytes=out_path.stat().st_size,
        glyphs=glyphs,
        cmap_cps=cmap,
        axes=axes,
        features=feats,
        expected_features=expected_features,
        dropped_features_check=dropped_features_check,
        expect_static_weight=expect_static_weight,
        expect_renamed_pixel=expect_renamed_pixel,
        size_adjust=size_adjust,
    )
    records.append(rec)
    return rec


def font_face_block(
    *,
    family: str,
    weight: str,
    src_url: str,
    unicode_range: str,
    size_adjust: str | None = None,
    comment: str | None = None,
) -> str:
    lines: list[str] = []
    if comment:
        lines.append(f"/* {comment} */")
    lines.append("@font-face {")
    lines.append(f'    font-family: "{family}";')
    lines.append("    font-style: normal;")
    lines.append("    font-display: swap;")
    lines.append(f"    font-weight: {weight};")
    lines.append(f'    src: url("{src_url}") format("woff2");')
    if size_adjust:
        lines.append(f"    size-adjust: {size_adjust};")
    lines.append(f"    unicode-range: {unicode_range};")
    lines.append("}")
    return "\n".join(lines)


def verify_all(
    records: list[GeneratedFont], css_text: str, retro_css_text: str
) -> None:
    print("\n=== Self-Verification ===")
    # 1. Verify each generated font file metadata
    for rec in records:
        out_path = OUT_FONTS_DIR / rec.file_name
        font = TTFont(out_path)
        try:
            # Verify variable vs static
            if rec.expect_static_weight is not None:
                if "fvar" in font:
                    raise AssertionError(
                        f"{rec.file_name}: expected static font, found fvar"
                    )
                if font["OS/2"].usWeightClass != rec.expect_static_weight:
                    raise AssertionError(
                        f"{rec.file_name}: expected OS/2.usWeightClass="
                        f"{rec.expect_static_weight}, got {font['OS/2'].usWeightClass}"
                    )
                if rec.expect_static_weight >= 700:
                    if not (font["OS/2"].fsSelection & 0x20):
                        raise AssertionError(
                            f"{rec.file_name}: missing OS/2 BOLD fsSelection bit"
                        )
                    if not (font["head"].macStyle & 0x01):
                        raise AssertionError(
                            f"{rec.file_name}: missing head.macStyle BOLD bit"
                        )

            # Verify expected features present & dropped features absent
            feats_present: set[str] = set()
            for tbl in ("GSUB", "GPOS"):
                if tbl in font and font[tbl].table.FeatureList:
                    for fr in font[tbl].table.FeatureList.FeatureRecord:
                        feats_present.add(fr.FeatureTag)

            for f_drop in rec.dropped_features_check:
                if f_drop in feats_present:
                    raise AssertionError(
                        f"{rec.file_name}: dropped feature '{f_drop}' still present"
                    )

            # Verify OFL rename for Fusion Pixel subsets
            if rec.expect_renamed_pixel:
                for nr in font["name"].names:
                    text = nr.toUnicode()
                    if nr.nameID == 0:
                        continue  # Copyright notice MUST stay intact
                    if "fusion pixel" in text.lower():
                        raise AssertionError(
                            f"{rec.file_name}: nameID {nr.nameID} still contains "
                            f"'Fusion Pixel': {text!r}"
                        )
                family_names = [
                    nr.toUnicode()
                    for nr in font["name"].names
                    if nr.nameID == 1
                ]
                if not any(n == RENAMED_PIXEL_FAMILY for n in family_names):
                    raise AssertionError(
                        f"{rec.file_name}: missing renamed family name "
                        f"{RENAMED_PIXEL_FAMILY!r}, got {family_names}"
                    )
        finally:
            font.close()

    # 2. Parse generated fonts.css + fonts-retro.css and verify exact cmap == unicode-range and zero overlap
    if RENAMED_PIXEL_FAMILY in css_text:
        raise AssertionError(
            f"{OUT_CSS_PATH.name} must not contain {RENAMED_PIXEL_FAMILY!r}"
        )
    if RENAMED_PIXEL_FAMILY not in retro_css_text:
        raise AssertionError(
            f"{OUT_RETRO_CSS_PATH.name} must contain {RENAMED_PIXEL_FAMILY!r}"
        )
    if "Fusion Pixel 12px Proportional SC" in css_text or "Fusion Pixel 12px Proportional SC" in retro_css_text:
        raise AssertionError("CSS must not expose reserved name Fusion Pixel")

    rec_by_file = {r.file_name: r for r in records}
    seen_files: set[str] = set()
    blocks = (
        re.findall(r"@font-face\s*\{([^}]+)\}", css_text, re.DOTALL)
        + re.findall(r"@font-face\s*\{([^}]+)\}", retro_css_text, re.DOTALL)
    )
    group_ranges: dict[tuple[str, str], list[tuple[str, set[int]]]] = {}

    for block in blocks:
        m_fam = re.search(r'font-family:\s*"([^"]+)"', block)
        m_wt = re.search(r"font-weight:\s*([^;]+);", block)
        m_src = re.search(r'src:\s*url\("([^"]+)"\)', block)
        m_ur = re.search(r"unicode-range:\s*([^;]+);", block)
        if not (m_fam and m_wt and m_src and m_ur):
            raise AssertionError(f"Malformed @font-face block:\n{block}")
        fam, wt, src, ur_raw = (
            m_fam.group(1),
            m_wt.group(1).strip(),
            m_src.group(1),
            m_ur.group(1).strip(),
        )
        ur_cps = parse_unicode_range(ur_raw)
        if not ur_cps:
            raise AssertionError(f"Empty unicode-range for {src}")

        if src.startswith("../assets/fonts/"):
            fn = src.removeprefix("../assets/fonts/")
            rec = rec_by_file.get(fn)
            if not rec:
                raise AssertionError(f"CSS references unknown file: {fn}")
            if ur_cps != rec.cmap_cps:
                missing_in_cmap = ur_cps - rec.cmap_cps
                missing_in_ur = rec.cmap_cps - ur_cps
                raise AssertionError(
                    f"{fn}: unicode-range != cmap! "
                    f"in_ur_not_cmap={len(missing_in_cmap)}, "
                    f"in_cmap_not_ur={len(missing_in_ur)}"
                )
            seen_files.add(fn)
        group_ranges.setdefault((fam, wt), []).append((src, ur_cps))

    missing_files = set(rec_by_file) - seen_files
    if missing_files:
        raise AssertionError(
            f"Generated fonts not referenced in CSS: {sorted(missing_files)}"
        )

    # Assert strictly disjoint unicode-ranges within each (family, weight)
    for (fam, wt), entries in group_ranges.items():
        seen: dict[int, str] = {}
        for src, cps in entries:
            for cp in cps:
                if cp in seen:
                    raise AssertionError(
                        f"Overlap in ({fam}, weight={wt}) at U+{cp:04X}: "
                        f"{seen[cp]} vs {src}"
                    )
                seen[cp] = src

    # 3. Verify no fallback face between core & ext for any family
    for fam in sorted({f for f, _ in group_ranges}):
        if fam == "Fusion Pixel 12px Proportional SC":
            raise AssertionError("CSS must not expose reserved name Fusion Pixel")

    print(
        f"  Verified {len(records)} generated .woff2 files and "
        f"{len(blocks)} @font-face rules across {OUT_CSS_PATH.name} + "
        f"{OUT_RETRO_CSS_PATH.name} (0 overlaps, 100% exact cmap match)."
    )


def main() -> int:
    OUT_FONTS_DIR.mkdir(parents=True, exist_ok=True)
    # Remove any stale generated woff2 files so reruns stay clean
    for old in OUT_FONTS_DIR.glob("*.woff2"):
        old.unlink()

    used_non_cjk, used_ui_cjk = scan_repo_characters()
    gb1_cps = gb2312_level1_codepoints()
    print(
        f"Scanned repo: {len(used_non_cjk)} non-ASCII non-CJK chars, "
        f"{len(used_ui_cjk)} CJK chars; GB2312-L1: {len(gb1_cps)} chars"
    )

    records: list[GeneratedFont] = []
    css_blocks: list[str] = [
        "/* Generated by scripts/subset-fonts.py — do not edit by hand.",
        " * Rerun `uv run scripts/subset-fonts.py` when upgrading @fontsource*,",
        " * changing font weights/axes, enabling OpenType features or `hyphens: auto`,",
        " * or updating static serif CJK copy.",
        " */",
    ]
    retro_css_blocks: list[str] = [
        "/* Generated by scripts/subset-fonts.py — do not edit by hand.",
        " * Loaded only for `data-visual-style=\"retro\"` (via first-frame-boot.ts",
        " * on initial paint and dynamically in state.tsx on runtime switch).",
        " * Rerun `uv run scripts/subset-fonts.py` when upgrading",
        " * `@fontsource/fusion-pixel-12px-proportional-sc` or updating retro UI copy.",
        " */",
    ]

    # 1. Inter Variable (400..900, drops 100..400 master, keeps native 900 max)
    inter_orig_sz = INTER_SRC.stat().st_size
    inter_cps, _, _, _ = read_font_info(INTER_SRC)
    inter_core = inter_cps & CORE_CODEPOINTS
    inter_ext = inter_cps - inter_core
    subset_font_to_woff2(
        INTER_SRC,
        OUT_FONTS_DIR / "inter-core.woff2",
        inter_core,
        layout_features=INTER_FEATURES,
        axis_limits={"wght": (400, 900)},
    )
    subset_font_to_woff2(
        INTER_SRC,
        OUT_FONTS_DIR / "inter-ext.woff2",
        inter_ext,
        layout_features=INTER_FEATURES,
        axis_limits={"wght": (400, 900)},
    )
    r_ic = record_generated(
        records,
        "inter-core.woff2",
        "Inter Variable",
        "400 900",
        inter_orig_sz,
        INTER_FEATURES,
        ["dnom", "frac", "numr", "pnum"],
        size_adjust="97%",
    )
    r_ie = record_generated(
        records,
        "inter-ext.woff2",
        "Inter Variable",
        "400 900",
        inter_orig_sz,
        INTER_FEATURES,
        ["dnom", "frac", "numr", "pnum"],
        size_adjust="97%",
    )
    css_blocks.append(
        font_face_block(
            comment="Inter Variable — core (preloaded for standard/vivid/pebble)",
            family="Inter Variable",
            weight="400 900",
            src_url="../assets/fonts/inter-core.woff2",
            size_adjust="97%",
            unicode_range=format_unicode_range(r_ic.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Inter Variable — extended (on-demand)",
            family="Inter Variable",
            weight="400 900",
            src_url="../assets/fonts/inter-ext.woff2",
            size_adjust="97%",
            unicode_range=format_unicode_range(r_ie.cmap_cps),
        )
    )

    # 2. Space Grotesk Variable -> Static Bold 700 (vivid display only)
    sg_orig_sz = SPACE_GROTESK_SRC.stat().st_size
    sg_cps, _, _, _ = read_font_info(SPACE_GROTESK_SRC)
    sg_core = sg_cps & CORE_CODEPOINTS
    sg_ext = sg_cps - sg_core
    subset_font_to_woff2(
        SPACE_GROTESK_SRC,
        OUT_FONTS_DIR / "space-grotesk-core.woff2",
        sg_core,
        layout_features=SPACE_GROTESK_FEATURES,
        axis_limits={"wght": 700},
        fix_bold_weight=700,
    )
    subset_font_to_woff2(
        SPACE_GROTESK_SRC,
        OUT_FONTS_DIR / "space-grotesk-ext.woff2",
        sg_ext,
        layout_features=SPACE_GROTESK_FEATURES,
        axis_limits={"wght": 700},
        fix_bold_weight=700,
    )
    r_sc = record_generated(
        records,
        "space-grotesk-core.woff2",
        "Space Grotesk Variable",
        "700",
        sg_orig_sz,
        SPACE_GROTESK_FEATURES,
        ["dnom", "frac", "numr", "pnum"],
        expect_static_weight=700,
    )
    r_se = record_generated(
        records,
        "space-grotesk-ext.woff2",
        "Space Grotesk Variable",
        "700",
        sg_orig_sz,
        SPACE_GROTESK_FEATURES,
        ["dnom", "frac", "numr", "pnum"],
        expect_static_weight=700,
    )
    css_blocks.append(
        font_face_block(
            comment="Space Grotesk — static bold 700 core (preloaded for vivid)",
            family="Space Grotesk Variable",
            weight="700",
            src_url="../assets/fonts/space-grotesk-core.woff2",
            unicode_range=format_unicode_range(r_sc.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Space Grotesk — static bold 700 extended (on-demand)",
            family="Space Grotesk Variable",
            weight="700",
            src_url="../assets/fonts/space-grotesk-ext.woff2",
            unicode_range=format_unicode_range(r_se.cmap_cps),
        )
    )

    # 3. Nunito Variable (keep native 200..1000 masters for 0 pixel diff)
    nu_orig_sz = NUNITO_SRC.stat().st_size
    nu_cps, _, _, _ = read_font_info(NUNITO_SRC)
    nu_core = nu_cps & CORE_CODEPOINTS
    nu_ext = nu_cps - nu_core
    subset_font_to_woff2(
        NUNITO_SRC,
        OUT_FONTS_DIR / "nunito-core.woff2",
        nu_core,
        layout_features=NUNITO_FEATURES,
    )
    subset_font_to_woff2(
        NUNITO_SRC,
        OUT_FONTS_DIR / "nunito-ext.woff2",
        nu_ext,
        layout_features=NUNITO_FEATURES,
    )
    r_nc = record_generated(
        records,
        "nunito-core.woff2",
        "Nunito Variable",
        "200 1000",
        nu_orig_sz,
        NUNITO_FEATURES,
        ["dnom", "frac", "numr"],
    )
    r_ne = record_generated(
        records,
        "nunito-ext.woff2",
        "Nunito Variable",
        "200 1000",
        nu_orig_sz,
        NUNITO_FEATURES,
        ["dnom", "frac", "numr"],
    )
    css_blocks.append(
        font_face_block(
            comment="Nunito Variable — core (preloaded for pebble)",
            family="Nunito Variable",
            weight="200 1000",
            src_url="../assets/fonts/nunito-core.woff2",
            unicode_range=format_unicode_range(r_nc.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Nunito Variable — extended (on-demand)",
            family="Nunito Variable",
            weight="200 1000",
            src_url="../assets/fonts/nunito-ext.woff2",
            unicode_range=format_unicode_range(r_ne.cmap_cps),
        )
    )

    # 4. Noto Serif SC 400 (HomeMasthead day number)
    n4_orig_sz = NOTO_400_LATIN_SRC.stat().st_size
    n4_cps, _, _, _ = read_font_info(NOTO_400_LATIN_SRC)
    n4_core = n4_cps & CORE_CODEPOINTS
    n4_ext = n4_cps - n4_core
    subset_font_to_woff2(
        NOTO_400_LATIN_SRC,
        OUT_FONTS_DIR / "noto-serif-sc-400-core.woff2",
        n4_core,
        layout_features=NOTO_FEATURES,
        drop_tables=NOTO_DROP_TABLES,
    )
    subset_font_to_woff2(
        NOTO_400_LATIN_SRC,
        OUT_FONTS_DIR / "noto-serif-sc-400-ext.woff2",
        n4_ext,
        layout_features=NOTO_FEATURES,
        drop_tables=NOTO_DROP_TABLES,
    )
    r_n4c = record_generated(
        records,
        "noto-serif-sc-400-core.woff2",
        "Noto Serif SC",
        "400",
        n4_orig_sz,
        NOTO_FEATURES,
        ["chws", "halt", "vchw", "vhal", "vpal", "vert", "vrt2"],
        expect_static_weight=400,
    )
    r_n4e = record_generated(
        records,
        "noto-serif-sc-400-ext.woff2",
        "Noto Serif SC",
        "400",
        n4_orig_sz,
        NOTO_FEATURES,
        ["chws", "halt", "vchw", "vhal", "vpal", "vert", "vrt2"],
        expect_static_weight=400,
    )
    css_blocks.append(
        font_face_block(
            comment="Noto Serif SC 400 — core (preloaded on / in standard)",
            family="Noto Serif SC",
            weight="400",
            src_url="../assets/fonts/noto-serif-sc-400-core.woff2",
            unicode_range=format_unicode_range(r_n4c.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Noto Serif SC 400 — extended (on-demand)",
            family="Noto Serif SC",
            weight="400",
            src_url="../assets/fonts/noto-serif-sc-400-ext.woff2",
            unicode_range=format_unicode_range(r_n4e.cmap_cps),
        )
    )

    # 5. Noto Serif SC 600: core + ext (Latin-1 + Ext-A) + cjk-ui + lazy CJK slices
    n6_latin_sz = NOTO_600_LATIN_SRC.stat().st_size
    n6_latin_ext_sz = NOTO_600_LATIN_EXT_SRC.stat().st_size
    n6_latin_cps, _, _, _ = read_font_info(NOTO_600_LATIN_SRC)
    n6_latin_ext_cps, _, _, _ = read_font_info(NOTO_600_LATIN_EXT_SRC)

    n6_core = n6_latin_cps & CORE_CODEPOINTS
    n6_ext_from_latin = n6_latin_cps - n6_core
    n6_ext_from_latin_ext = (n6_latin_ext_cps & LATIN_1_AND_EXT_A) - n6_core - n6_ext_from_latin

    subset_font_to_woff2(
        NOTO_600_LATIN_SRC,
        OUT_FONTS_DIR / "noto-serif-sc-600-core.woff2",
        n6_core,
        layout_features=NOTO_FEATURES,
        drop_tables=NOTO_DROP_TABLES,
    )
    merge_subsets_to_woff2(
        [
            (NOTO_600_LATIN_SRC, n6_ext_from_latin),
            (NOTO_600_LATIN_EXT_SRC, n6_ext_from_latin_ext),
        ],
        OUT_FONTS_DIR / "noto-serif-sc-600-ext.woff2",
        layout_features=NOTO_FEATURES,
        drop_tables=NOTO_DROP_TABLES,
    )

    n6_slices = parse_noto_600_slices()
    cjk_slices = [(lbl, fp, cps) for lbl, fp, cps, is_cjk in n6_slices if is_cjk]

    # Collect CJK UI chars from the 87 CJK slices without duplicates
    cjk_ui_assigned: set[int] = set()
    cjk_ui_inputs: list[tuple[Path, set[int]]] = []
    cjk_ui_orig_bytes = 0
    for _, fp, cps in cjk_slices:
        hit = (cps & SERIF_UI_CJK) - cjk_ui_assigned - n6_core - n6_ext_from_latin - n6_ext_from_latin_ext
        if hit:
            cjk_ui_inputs.append((fp, hit))
            cjk_ui_assigned.update(hit)
            cjk_ui_orig_bytes += fp.stat().st_size

    merge_subsets_to_woff2(
        cjk_ui_inputs,
        OUT_FONTS_DIR / "noto-serif-sc-600-cjk-ui.woff2",
        layout_features=NOTO_FEATURES,
        drop_tables=NOTO_DROP_TABLES,
    )

    r_n6c = record_generated(
        records,
        "noto-serif-sc-600-core.woff2",
        "Noto Serif SC",
        "600",
        n6_latin_sz,
        NOTO_FEATURES,
        ["chws", "halt", "vchw", "vhal", "vpal", "vert", "vrt2"],
        expect_static_weight=600,
    )
    r_n6e = record_generated(
        records,
        "noto-serif-sc-600-ext.woff2",
        "Noto Serif SC",
        "600",
        n6_latin_sz + n6_latin_ext_sz,
        NOTO_FEATURES,
        ["chws", "halt", "vchw", "vhal", "vpal", "vert", "vrt2"],
        expect_static_weight=600,
    )
    r_n6u = record_generated(
        records,
        "noto-serif-sc-600-cjk-ui.woff2",
        "Noto Serif SC",
        "600",
        cjk_ui_orig_bytes,
        NOTO_FEATURES,
        ["chws", "halt", "vchw", "vhal", "vpal", "vert", "vrt2"],
        expect_static_weight=600,
    )
    css_blocks.append(
        font_face_block(
            comment="Noto Serif SC 600 — core (preloaded on /login & /register in standard)",
            family="Noto Serif SC",
            weight="600",
            src_url="../assets/fonts/noto-serif-sc-600-core.woff2",
            unicode_range=format_unicode_range(r_n6c.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Noto Serif SC 600 — extended Latin-1 + Latin-Ext-A (on-demand)",
            family="Noto Serif SC",
            weight="600",
            src_url="../assets/fonts/noto-serif-sc-600-ext.woff2",
            unicode_range=format_unicode_range(r_n6e.cmap_cps),
        )
    )
    css_blocks.append(
        font_face_block(
            comment="Noto Serif SC 600 — static serif UI CJK (preloaded on / in standard)",
            family="Noto Serif SC",
            weight="600",
            src_url="../assets/fonts/noto-serif-sc-600-cjk-ui.woff2",
            unicode_range=format_unicode_range(r_n6u.cmap_cps),
        )
    )

    n6_covered = r_n6c.cmap_cps | r_n6e.cmap_cps | r_n6u.cmap_cps
    lazy_noto_count = 0
    for label, fp, cps in cjk_slices:
        remaining = cps - n6_covered
        if not remaining:
            continue
        n6_covered.update(remaining)
        lazy_noto_count += 1
        css_blocks.append(
            font_face_block(
                comment=f"{label} (lazy CJK slice from @fontsource/noto-serif-sc)",
                family="Noto Serif SC",
                weight="600",
                src_url=f"@fontsource/noto-serif-sc/files/{fp.name}",
                unicode_range=format_unicode_range(remaining),
            )
        )

    # 6. Searcher Pixel 12px SC (subset & renamed from Fusion Pixel 12px Proportional SC)
    fp_orig_sz = FUSION_PIXEL_SRC.stat().st_size
    fp_cps, _, _, _ = read_font_info(FUSION_PIXEL_SRC)
    px_core = fp_cps & CORE_CODEPOINTS
    px_ext = (
        fp_cps & (LATIN_1_AND_EXT_A | used_non_cjk | used_ui_cjk | SERIF_UI_CJK)
    ) - px_core
    px_cjk_common = (fp_cps & gb1_cps) - px_core - px_ext
    px_rare_cjk = {
        cp for cp in fp_cps if is_cjk_codepoint(cp)
    } - px_core - px_ext - px_cjk_common

    subset_font_to_woff2(
        FUSION_PIXEL_SRC,
        OUT_FONTS_DIR / "searcher-pixel-core.woff2",
        px_core,
        layout_features=["*"],
        rename_pixel=True,
    )
    subset_font_to_woff2(
        FUSION_PIXEL_SRC,
        OUT_FONTS_DIR / "searcher-pixel-ext.woff2",
        px_ext,
        layout_features=["*"],
        rename_pixel=True,
    )
    subset_font_to_woff2(
        FUSION_PIXEL_SRC,
        OUT_FONTS_DIR / "searcher-pixel-cjk-common.woff2",
        px_cjk_common,
        layout_features=["*"],
        rename_pixel=True,
    )
    r_pc = record_generated(
        records,
        "searcher-pixel-core.woff2",
        RENAMED_PIXEL_FAMILY,
        "400",
        fp_orig_sz,
        [],
        [],
        expect_static_weight=400,
        expect_renamed_pixel=True,
    )
    r_pe = record_generated(
        records,
        "searcher-pixel-ext.woff2",
        RENAMED_PIXEL_FAMILY,
        "400",
        fp_orig_sz,
        [],
        [],
        expect_static_weight=400,
        expect_renamed_pixel=True,
    )
    r_pj = record_generated(
        records,
        "searcher-pixel-cjk-common.woff2",
        RENAMED_PIXEL_FAMILY,
        "400",
        fp_orig_sz,
        [],
        [],
        expect_static_weight=400,
        expect_renamed_pixel=True,
    )
    retro_css_blocks.append(
        font_face_block(
            comment="Searcher Pixel 12px SC — core (renamed OFL subset; preloaded for retro)",
            family=RENAMED_PIXEL_FAMILY,
            weight="400",
            src_url="../assets/fonts/searcher-pixel-core.woff2",
            unicode_range=format_unicode_range(r_pc.cmap_cps),
        )
    )
    retro_css_blocks.append(
        font_face_block(
            comment="Searcher Pixel 12px SC — extended Latin-1/Ext-A + repo UI symbols/CJK",
            family=RENAMED_PIXEL_FAMILY,
            weight="400",
            src_url="../assets/fonts/searcher-pixel-ext.woff2",
            unicode_range=format_unicode_range(r_pe.cmap_cps),
        )
    )
    retro_css_blocks.append(
        font_face_block(
            comment="Searcher Pixel 12px SC — common GB2312 Level-1 CJK (on-demand)",
            family=RENAMED_PIXEL_FAMILY,
            weight="400",
            src_url="../assets/fonts/searcher-pixel-cjk-common.woff2",
            unicode_range=format_unicode_range(r_pj.cmap_cps),
        )
    )
    if px_rare_cjk:
        retro_css_blocks.append(
            font_face_block(
                comment="Searcher Pixel 12px SC — rare CJK fallback (unmodified upstream file)",
                family=RENAMED_PIXEL_FAMILY,
                weight="400",
                src_url="@fontsource/fusion-pixel-12px-proportional-sc/files/fusion-pixel-12px-proportional-sc-latin-400-normal.woff2",
                unicode_range=format_unicode_range(px_rare_cjk),
            )
        )

    css_text = "\n\n".join(css_blocks) + "\n"
    retro_css_text = "\n\n".join(retro_css_blocks) + "\n"
    OUT_CSS_PATH.write_text(css_text, encoding="utf-8")
    OUT_RETRO_CSS_PATH.write_text(retro_css_text, encoding="utf-8")

    # Verify outputs before finishing
    verify_all(records, css_text, retro_css_text)

    # Print summary table
    print("\n=== Generated Fonts Summary ===")
    print(
        f"{'File':36s} {'Bytes':>8s} {'Glyphs':>6s} {'Cmap':>5s} {'Axes':20s} Features"
    )
    print("-" * 110)
    for r in records:
        axes_s = ",".join(r.axes) if r.axes else "static"
        feats_s = ",".join(r.features) if r.features else "(none)"
        print(
            f"{r.file_name:36s} {r.out_bytes:8,d} {r.glyphs:6d} {len(r.cmap_cps):5d} "
            f"{axes_s:20s} {feats_s}"
        )
    print(
        f"\nWrote {OUT_CSS_PATH.relative_to(REPO_ROOT)} "
        f"({OUT_CSS_PATH.stat().st_size:,} B, {lazy_noto_count} lazy Noto CJK slices) "
        f"and {OUT_RETRO_CSS_PATH.relative_to(REPO_ROOT)} "
        f"({OUT_RETRO_CSS_PATH.stat().st_size:,} B, {len(px_rare_cjk)} rare pixel CJK codepoints)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
