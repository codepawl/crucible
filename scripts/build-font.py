# Writes two tables from one TrueType font, as plain integers:
#   src/font-default.js          the printable ASCII outlines (unchanged by the extended table)
#   src/font-latin-extended.js   Latin-1, Latin Extended-A, Vietnamese and the dong sign, as outlines plus composed letters
#   uv run --no-project --with fonttools python scripts/build-font.py <DejaVuSans.ttf>
# The bundled font is DejaVu Sans 2.37 (Bitstream Vera licence, public domain changes; notice in THIRD-PARTY-NOTICES.md).
# An accented letter is stored the way the font stores it: the outlines of its base letter and marks plus where each sits,
# so the table stays small and every outline comes from the font unedited.
import json
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

FIRST_CHARACTER = 32
LAST_CHARACTER = 126
SOURCE_FOLDER = Path(__file__).resolve().parent.parent / "src"
OUTPUT = SOURCE_FOLDER / "font-default.js"
EXTENDED_OUTPUT = SOURCE_FOLDER / "font-latin-extended.js"
EXTENDED_RANGES = [
    (0x00A0, 0x00FF),  # Latin-1 Supplement
    (0x0100, 0x017F),  # Latin Extended-A
    (0x01A0, 0x01A1),  # O and U with horn
    (0x01AF, 0x01B0),
    (0x1EA0, 0x1EF9),  # Latin Extended Additional: every Vietnamese letter with a tone mark
    (0x20AB, 0x20AB),  # dong sign
]


def glyph_record(font, name):
    glyph = font["glyf"][name]
    record = [font["hmtx"][name][0]]
    if glyph.numberOfContours <= 0:
        return record
    coordinates, end_points, flags = glyph.getCoordinates(font["glyf"])
    start = 0
    for end in end_points:
        contour = []
        for index in range(start, end + 1):
            x, y = coordinates[index]
            contour.extend([int(x), int(y), flags[index] & 1])
        # Some fonts keep a one-point contour as an anchor; it has no area.
        if len(contour) >= 9:
            record.append(contour)
        start = end + 1
    return record


class ScaledComponentError(Exception):
    """A glyph built with a scaled component; such glyphs (fractions, superscripts) are left out."""


def simple_leaves(font, name, offset_x, offset_y):
    """The simple glyphs a composite glyph is made of, each with its total offset."""
    glyph = font["glyf"][name]
    if not glyph.isComposite():
        return [(name, offset_x, offset_y)]
    leaves = []
    for component in glyph.components:
        if hasattr(component, "firstPt") or hasattr(component, "transform"):
            raise ScaledComponentError(f"{name}: component {component.glyphName} is scaled or point-matched.")
        leaves.extend(simple_leaves(font, component.glyphName, offset_x + component.x, offset_y + component.y))
    return leaves


def extended_characters(cmap):
    return [chr(code) for first, last in EXTENDED_RANGES for code in range(first, last + 1) if code in cmap]


def extended_table(font, cmap):
    characters = extended_characters(cmap)
    glyph_names_by_character = {character: cmap[ord(character)] for character in characters}
    character_by_glyph_name = {}
    for code in sorted(cmap):
        character_by_glyph_name.setdefault(cmap[code], chr(code))
    glyphs = {}
    parts = {}
    composed = {}
    for character in characters:
        name = glyph_names_by_character[character]
        if not font["glyf"][name].isComposite():
            glyphs[character] = glyph_record(font, name)
            continue
        entry = [font["hmtx"][name][0]]
        try:
            leaves = simple_leaves(font, name, 0, 0)
        except ScaledComponentError:
            print(f"Left out {character!r}: it is built from a scaled component.")
            continue
        for leaf_name, offset_x, offset_y in leaves:
            leaf_character = character_by_glyph_name.get(leaf_name)
            ascii_leaf = leaf_character is not None and FIRST_CHARACTER <= ord(leaf_character) <= LAST_CHARACTER
            if ascii_leaf or leaf_character in glyph_names_by_character:
                reference = leaf_character
            else:
                reference = leaf_name
                parts[leaf_name] = glyph_record(font, leaf_name)
            placement = [reference, offset_x, offset_y]
            # DejaVu draws some marks twice at one spot (for example the dot below in the circumflex letters); a second copy is a coplanar duplicate solid.
            if any(entry[index:index + 3] == placement for index in range(1, len(entry), 3)):
                continue
            entry.extend(placement)
        composed[character] = entry
    return {"glyphs": glyphs, "parts": parts, "composed": composed}


def write_module(path, header, export_name, table):
    text = json.dumps(table, separators=(",", ":"), ensure_ascii=False)
    path.write_text(f"{header}export const {export_name} = JSON.parse({json.dumps(text, ensure_ascii=False)});\n", encoding="utf-8")
    return len(text)


def main():
    font = TTFont(sys.argv[1])
    cmap = font.getBestCmap()
    glyphs = {}
    for code in range(FIRST_CHARACTER, LAST_CHARACTER + 1):
        glyphs[chr(code)] = glyph_record(font, cmap[code])
    table = {
        "name": "DejaVu Sans",
        "unitsPerEm": font["head"].unitsPerEm,
        "ascender": font["hhea"].ascent,
        "descender": font["hhea"].descent,
        "glyphs": glyphs,
    }
    header = (
        "// DejaVu Sans 2.37, printable ASCII outlines, generated by scripts/build-font.py. Copyright (c) 2003 Bitstream, Inc.\n"
        "// Changes by DejaVu are in the public domain. Licence text: THIRD-PARTY-NOTICES.md.\n"
        "// Glyph: [advance, contour...]. Contour: x, y, onCurve repeated, in font units (TrueType quadratic points).\n"
    )
    size = write_module(OUTPUT, header, "DEFAULT_FONT_DATA", table)
    print(f"Wrote {size} bytes for {len(glyphs)} glyphs.")
    extended_header = (
        "// DejaVu Sans 2.37, Latin-1, Latin Extended-A, Vietnamese and the dong sign, generated by scripts/build-font.py.\n"
        "// Copyright (c) 2003 Bitstream, Inc. Changes by DejaVu are in the public domain. Licence text: THIRD-PARTY-NOTICES.md.\n"
        "// glyphs: character -> [advance, contour...] as in font-default.js. parts: outlines with no character of their own (the marks).\n"
        "// composed: character -> [advance, part, x, y, part, x, y, ...]; a one-character part is an ASCII or glyphs entry, a longer one a parts entry.\n"
    )
    extended = extended_table(font, cmap)
    size = write_module(EXTENDED_OUTPUT, extended_header, "EXTENDED_FONT_DATA", extended)
    print(f"Wrote {size} bytes for {len(extended['glyphs'])} outlines, {len(extended['parts'])} parts, {len(extended['composed'])} composed letters.")


main()
