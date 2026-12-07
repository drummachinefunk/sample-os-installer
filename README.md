# MPC Sample OS installer

A static page that installs **Beat Works** or **Mix Works** (and, if wanted, the
[SampleBoot](https://sampleboot.com) boot menu) on the Akai MPC Sample's SD card, from
Chrome or Edge on a computer. It downloads the release zip from this site, unpacks it in the
browser, and writes it to the card through the File System Access API. Then it reads every file
back to check it. Nothing is uploaded. There is no server code. GitHub Pages serves it as is.

## Layout

| Path | What |
|---|---|
| `index.html` | a loader that never changes: reads `version.json` past every cache, then loads the rest |
| `app.html`, `style.css` | the page's markup and look (Beat Works' NIGHT theme, IBM Plex Sans) |
| `version.json` | the current version stamp, written by `tools/stamp.py` |
| `js/unzip.js` | zip reader: central directory, `DecompressionStream("deflate-raw")`, CRC-32; `sha256()` |
| `js/plan.js` | pure planner: what goes where on a given card (top level, SampleBoot `mods/`, another OS) |
| `js/card.js` | the card: `scan()`, `apply()`, `verify()` through File System Access handles |
| `js/app.js` | the page's flow |
| `releases/releases.json` | products and their releases, newest first (zip path, size, SHA-256) |
| `releases/<product>/<product>-<version>-sdcard.zip` | the zips `make sdcard` builds in `mpcseq/` |
| `releases/sampleboot/SampleBoot-<version>.zip` | SampleBoot's official release zip by pxcm (MIT), unchanged; its LICENSE goes on the card with it |
| `tools/add_release.py` | adds a zip to `releases/` and `releases.json` |
| `test/` | Node tests (`npm test`): planner cases, the real zips, card.js on in-memory handles |

## Adding a release

```sh
cd ../mpcseq && make sdcard && cd ../installer
python3 tools/add_release.py beatworks 0.2.0 ../mpcseq/dist/beatworks/beatworks-sdcard.zip --notes "What changed."
npm test
git add releases && git commit -m "Beat Works 0.2.0" && git push
```

For a new SampleBoot release: download its zip from github.com/pxcm/SampleBoot/releases, then
`python3 tools/add_release.py sampleboot 1.0.7 SampleBoot-1.0.7.zip` (replaces the old one).

Old releases stay in the version menu. Don't change a published zip: add a new version instead.
`--replace` is only for fixing one before it goes out.

## What the page does to a card

- **Empty or stock card:** writes the zip's files at the top level.
- **Beat Works already there:** updates it (version from `autorun/install.json`, which the
  installer writes).
- **SampleBoot on the card:** installs into `autorun/mods/Beat Works/`, or the folder that already
  holds it. SampleBoot's own `autorun.sh` and `autorun/` files are left alone.
- **Another OS at the top level:** the user chooses. *Keep it* (the default) installs
  SampleBoot, and moves the OS into its menu as its release was (`autorun/mods/<name>/autorun/`
  and `autorun.sh`, a layout SampleBoot 1.0.6 starts). *Replace it* moves it whole to
  `OS-BACKUP-<date>/`. Nothing is deleted either way.
- **No SampleBoot yet:** "Also install SampleBoot" is offered. Our own top-level copy then
  moves into the menu.
- **User data** (`BEATWORKS/`, `MIXWORKS/`, `chords/`): never replaced. Licence files are updated,
  and read-me files are added only if missing.
- **Use a ZIP:** also takes other systems' release zips, flat (Melodee) or inside a folder (DFOS).
  Only their `autorun.sh` and `autorun/` go on the card; under SampleBoot they go into the menu as
  their release is (`autorun/mods/<name>/autorun/` and `autorun.sh`).
- **Nothing of the user's is deleted.** Remove takes off only the files the install wrote (listed
  in `install.json`), then the folder if nothing else is in it. A leftover `autorun.sh` is renamed
  `autorun.sh-before-<product>-<date>`. A move never lands on something that exists, and without
  the browser's `move()` the copy is checked byte for byte before the original goes. A system left
  in `SAMPLEBOOT-MOVE-<date>/` by a stopped install goes into SampleBoot's menu on the next install.
  `test/card.test.mjs` checks every case: every file on the card before is still there after.
- **Write order:** data, then the program and scripts, then `autorun.json` and `autorun.check`,
  which are what make it start, and `install.json` last. Each file is committed whole (a swap file).

## Changing the page

After editing `app.html`, `style.css` or `js/`, run `python3 tools/stamp.py`. It writes the new
stamp to `version.json` and to the imports between the scripts. GitHub Pages lets browsers cache
files for 10 minutes, but `index.html` never changes and reads `version.json` with caching off,
then loads everything else under the new stamp. So every visit gets the newest installer, even
from a cached `index.html`. `npm test` fails while a stamp is stale. Don't put page content in
`index.html`.

## Local testing

```sh
npm run serve   # http://localhost:8000
npm test
```

`file://` doesn't work for downloads. Use the local server, or drop a zip on the page.

## Deploying

GitHub repository → Settings → Pages → Deploy from branch `main`, folder `/`. `.nojekyll` makes
Pages serve the files as they are. The zips are served from the same origin as the page, so
there's no CORS to set up.
