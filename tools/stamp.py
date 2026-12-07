#!/usr/bin/env python3
"""Stamps the page with a hash of its code: version.json, and the imports between the scripts.

    python3 tools/stamp.py          rewrite the stamps
    python3 tools/stamp.py --check  exit 1 if they are stale (npm test runs this)

GitHub Pages lets browsers cache files for 10 minutes. index.html never changes: it reads
version.json past every cache and loads app.html, style.css and js/app.js with ?v=HASH. app.js
imports the other scripts with the same ?v=HASH. So a change to any of them gives every URL a
new name, and even a cached index.html runs the newest code.
"""
import hashlib
import json
import pathlib
import re
import sys

SITE = pathlib.Path(__file__).resolve().parents[1]
CODE = sorted([SITE / "style.css", SITE / "app.html", *(SITE / "js").glob("*.js")])
VERSION = SITE / "version.json"
# from "./plan.js" in a script, with an optional old ?v=
LINK = re.compile(r'(from "\./[\w-]+\.js)(?:\?v=\w+)?"')


def stamp_of() -> str:
    h = hashlib.sha256()
    for f in CODE:
        # The stamps themselves are left out, or a file's hash would change with them.
        h.update(LINK.sub(r'\1"', f.read_text()).encode())
    return h.hexdigest()[:10]


def main() -> int:
    v = stamp_of()
    stale = []
    for f in (SITE / "js").glob("*.js"):
        old = f.read_text()
        new = LINK.sub(lambda m: f'{m.group(1)}?v={v}"', old)
        if new != old:
            stale.append(f.relative_to(SITE))
            if "--check" not in sys.argv:
                f.write_text(new)
    want = json.dumps({"v": v}) + "\n"
    if not VERSION.exists() or VERSION.read_text() != want:
        stale.append(VERSION.relative_to(SITE))
        if "--check" not in sys.argv:
            VERSION.write_text(want)
    if "--check" in sys.argv and stale:
        print(f"stale version stamps in {', '.join(map(str, stale))}: run python3 tools/stamp.py")
        return 1
    print(f"stamp {v}" + (f" written to {', '.join(map(str, stale))}" if stale and "--check" not in sys.argv else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
