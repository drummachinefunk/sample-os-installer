# MPC Sample OS installer

A web page that installs Beat Works or Mix Works, and optionally the
[SampleBoot](https://sampleboot.com) boot menu, on the Akai MPC Sample's SD card.

**Use it:** https://drummachinefunk.com/sample-os-installer/ in Google Chrome or Microsoft Edge on a
computer. Everything runs in the browser: nothing from your card is uploaded.

## Releases

Release zips live in `releases/`, listed in `releases/releases.json`. To add one:

```sh
python3 tools/add_release.py beatworks 0.2.0 path/to/beatworks-sdcard.zip --notes "What changed."
npm test
```

Published zips aren't changed; a fix goes out as a new version.

## Changing the page

After editing `app.html`, `style.css` or `js/`, run `python3 tools/stamp.py`, then `npm test`.
`npm run serve` serves the page locally.

## Licences

SampleBoot is by pxcm, MIT licence; its zip is hosted unchanged. IBM Plex Sans and Saira are under
the SIL Open Font License (`fonts/`).
