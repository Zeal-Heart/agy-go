#!/usr/bin/env python3
"""Syncs simple string-literal getters/methods in app_localizations_{en,zh}.dart
from merged app_{en,zh}.arb when the Flutter SDK CLI is not available locally.
"""

import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent / "app" / "lib" / "l10n"


def dart_escape(text: str, placeholders: set[str]) -> str:
    """Convert an ARB message string into a Dart single-quoted string literal body."""
    out = []
    i = 0
    while i < len(text):
        ch = text[i]
        if ch == "{" and placeholders:
            end = text.find("}", i + 1)
            if end > i + 1:
                name = text[i + 1 : end]
                if name in placeholders and name.isidentifier():
                    out.append("$" + name)
                    i = end + 1
                    continue
        if ch == "\\":
            out.append("\\\\")
        elif ch == "'":
            out.append("\\'")
        elif ch == "$":
            out.append("\\$")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        else:
            out.append(ch)
        i += 1
    return "'" + "".join(out) + "'"


def is_complex_icu(text: str, placeholders: set[str]) -> bool:
    if re.search(r"\{[A-Za-z0-9_]+,\s*(?:plural|select|selectordinal)", text):
        return True
    # Any brace expression that isn't a plain placeholder identifier is treated as complex ICU.
    for m in re.finditer(r"\{([^}]*)\}", text):
        if m.group(1) not in placeholders or not m.group(1).isidentifier():
            return True
    return False


def sync_locale(locale: str) -> int:
    arb_path = ROOT / f"app_{locale}.arb"
    dart_path = ROOT / "gen" / f"app_localizations_{locale}.dart"
    arb = json.loads(arb_path.read_text(encoding="utf-8"))
    src = dart_path.read_text(encoding="utf-8")

    updated = 0
    for key, val in arb.items():
        if key.startswith("@") or not isinstance(val, str):
            continue
        meta = arb.get(f"@{key}")
        placeholders = set((meta or {}).get("placeholders", {}).keys()) if isinstance(meta, dict) else set()
        if is_complex_icu(val, placeholders):
            continue

        lit = dart_escape(val, placeholders)

        if not placeholders:
            # Match `@override\n  String get <key> => '...';` (single or wrapped multi-line string literal)
            pat = re.compile(
                rf"(  @override\r?\n  String get {re.escape(key)} =>\s*\r?\n?\s*)'(?:\\.|[^'\\])*'(;)",
                re.MULTILINE,
            )
            # Also handle wrapped adjacent string literals produced by dart format
            pat_multi = re.compile(
                rf"(  @override\r?\n  String get {re.escape(key)} =>\s*\r?\n\s*)(?:'(?:\\.|[^'\\])*'\r?\n\s*)+;",
                re.MULTILINE,
            )
            m = pat.search(src)
            if m:
                new_decl = f"{m.group(1)}{lit}{m.group(2)}"
                if m.group(0) != new_decl:
                    src = src[: m.start()] + new_decl + src[m.end() :]
                    updated += 1
            else:
                mm = pat_multi.search(src)
                if mm:
                    new_decl = f"  @override\n  String get {key} => {lit};"
                    if mm.group(0) != new_decl:
                        src = src[: mm.start()] + new_decl + src[mm.end() :]
                        updated += 1
        else:
            pat = re.compile(
                rf"(  @override\r?\n  String {re.escape(key)}\([^)]*\) \{{\r?\n    return )'(?:\\.|[^'\\])*'(;\r?\n  \}})",
                re.MULTILINE,
            )
            m = pat.search(src)
            if m:
                new_decl = f"{m.group(1)}{lit}{m.group(2)}"
                if m.group(0) != new_decl:
                    src = src[: m.start()] + new_decl + src[m.end() :]
                    updated += 1

    dart_path.write_text(src, encoding="utf-8")
    print(f"Synced {dart_path.name}: updated {updated} getters")
    return updated


def main():
    for loc in ("en", "zh"):
        sync_locale(loc)


if __name__ == "__main__":
    main()
