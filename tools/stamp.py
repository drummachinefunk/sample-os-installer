#!/usr/bin/env python3
"""Stamps every script and stylesheet link with a hash of the page's code (?v=HASH).

    python3 tools/stamp.py          rewrite the stamps
    python3 tools/stamp.py --check  exit 1 if they are stale (npm test runs this)

GitHub Pages lets browsers cache files for 10 minutes. Without the stamps a browser can pair a
new index.html with an old cached js/app.js (or old app.js with new plan.js), and the page
breaks. With them, a change to any file gives every link a new URL.
"""
import hashlib
import pathlib
import re
import sys

SITE = pathlib.Path(__file__).resolve().parents[1]
CODE = sorted([SITE / "style.css", *(SITE / "js").glob("*.js")])
# src="js/app.js", href="style.css", from "./plan.js" — each with an optional old ?v=
LINK = re.compile(r'((?:src|href)="(?:js/[\w-]+\.js|style\.css)|from "\./[\w-]+\.js)(?:\?v=\w+)?"')


def stamp_of() -> str:
    h = hashlib.sha256()
    for f in CODE:
        # The stamps themselves are left out, or a file's hash would change with them.
        h.update(LINK.sub(r'\1"', f.read_text()).encode())
    return h.hexdigest()[:10]


def main() -> int:
    v = stamp_of()
    stale = []
    for f in [SITE / "index.html", *(SITE / "js").glob("*.js")]:
        old = f.read_text()
        new = LINK.sub(lambda m: f'{m.group(1)}?v={v}"', old)
        if new != old:
            stale.append(f.relative_to(SITE))
            if "--check" not in sys.argv:
                f.write_text(new)
    if "--check" in sys.argv and stale:
        print(f"stale version stamps in {', '.join(map(str, stale))}: run python3 tools/stamp.py")
        return 1
    print(f"stamp {v}" + (f" written to {', '.join(map(str, stale))}" if stale and "--check" not in sys.argv else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
