#!/usr/bin/env python3
"""Adds a release zip to the site.

    python3 tools/add_release.py PRODUCT VERSION ZIP [--notes TEXT] [--replace]

PRODUCT is beatworks or mixworks, ZIP the card zip `make sdcard` built
(mpcseq/dist/PRODUCT/PRODUCT-sdcard.zip). Copies it to
releases/PRODUCT/PRODUCT-VERSION-sdcard.zip and puts it first in releases/releases.json,
with its size and SHA-256. Older releases stay, so the page's version menu keeps them.
--replace overwrites a version that is already there (only before it is published).
"""
import argparse
import datetime
import hashlib
import json
import pathlib
import re
import shutil
import sys
import zipfile

SITE = pathlib.Path(__file__).resolve().parents[1]
INDEX = SITE / "releases" / "releases.json"
PRODUCTS = {
    "beatworks": {"title": "Beat Works", "tagline": "Sampler and sequencer: 64 pads, 64 sequences, synths, mixer, DJ mode",
                  "image": "img/beatworks.png"},
    "mixworks": {"title": "Mix Works", "tagline": "Two decks from the card, cue points, filters and DJ effects",
                 "image": "img/mixworks.png"},
}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("product", choices=sorted(PRODUCTS))
    ap.add_argument("version")
    ap.add_argument("zip", type=pathlib.Path)
    ap.add_argument("--notes", default="")
    ap.add_argument("--replace", action="store_true")
    args = ap.parse_args()

    if not re.fullmatch(r"\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?", args.version):
        sys.exit(f"version {args.version!r}: use MAJOR.MINOR.PATCH")
    with zipfile.ZipFile(args.zip) as z:
        names = set(z.namelist())
        bad = z.testzip()
    if bad:
        sys.exit(f"{args.zip}: {bad} is damaged")
    for need in ("autorun/autorun.json", "autorun/autorun.sh", "autorun/autorun.check", f"autorun/{args.product}"):
        if need not in names:
            sys.exit(f"{args.zip} has no {need}: not a {args.product} card zip")

    index = json.loads(INDEX.read_text()) if INDEX.exists() else {"products": []}
    product = next((p for p in index["products"] if p["id"] == args.product), None)
    if product is None:
        product = {"id": args.product, **PRODUCTS[args.product], "releases": []}
        index["products"].append(product)
    old = next((r for r in product["releases"] if r["version"] == args.version), None)
    if old and not args.replace:
        sys.exit(f"{args.product} {args.version} is already there (--replace to overwrite)")

    rel = pathlib.Path("releases") / args.product / f"{args.product}-{args.version}-sdcard.zip"
    (SITE / rel).parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(args.zip, SITE / rel)
    data = (SITE / rel).read_bytes()
    entry = {
        "version": args.version,
        "date": datetime.date.today().isoformat(),
        "zip": rel.as_posix(),
        "size": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "firmware": "1.3.0.12, or 1.4 with Developer Mode on",
        "notes": args.notes,
    }
    if old:
        product["releases"][product["releases"].index(old)] = entry
    else:
        product["releases"].insert(0, entry)
    INDEX.write_text(json.dumps(index, indent=2) + "\n")
    print(f"{rel} ({len(data)} bytes) added to {INDEX.relative_to(SITE)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
