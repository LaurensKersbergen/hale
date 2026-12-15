# Basie · Throughline

![Basie. Devices change. Your health history stays.](assets/share.png)

**The line is your health history. The glass is the tool you happen to be using.** A watch, phone and app take turns around the same line. For a moment even Basie disappears. That is the test in the [product vision](https://github.com/LaurensKersbergen/hale/blob/912b5893ab06d23824451aae6f63617b1bacd65e/docs/vision.md): you should be able to take your record and your work with you.

Open [index.html](index.html) from this folder or an extracted copy. **Play film** runs a single silent pass. Pause, resume or replay; press Escape in the player to return to the poster. Dawn and Night change the film, stills and downloads together. The guide works offline and never connects to a health archive.

For [http://127.0.0.1:4489/](http://127.0.0.1:4489/) on a Mac, double-click **Open-Basie.command** or run `python3 Open-Basie.command` from this folder. It serves this folder only, on loopback. Keep the server window open; press Control-C there to stop it. Add `--no-browser` to run without opening a tab.

## One record, three views

- [Personal answer](examples/morning.html) · Compare last night with the previous week and see which nights counted.
- [Developer example](examples/builder.html) · Inspect the switch between watches. Run `node examples/review.mjs` with Node 22+ to reproduce the result from [eight invented nights](examples/record.json), without a server or dependencies. Expect 372 minutes versus 408: **36 minutes less**, five nights recorded, two missing.
- [Team example](examples/integration.html) · See the specific summary a running app might request for 30 days. This is a concept. Hale’s current read permission covers the wider archive. The sample file is not an API contract or Hale export.

## Share the kit

- **Design:** [Download the design exports](downloads/basie-assets.zip). Includes SVGs, PNGs, matched app icons, credits, two 1080p films, stills, transparent artwork, fonts, tokens and swatches. See the [design rationale](reports/How%20playful%20AI%20brands%20work.md) and [production reference](reference/spec.md).
- **Codex or Claude:** give them the entire `basie-brand-kit` folder or the full ZIP, not just the design download. Copy the brief in [For agents](index.html#handoff). [CLAUDE.md](CLAUDE.md) imports [AGENTS.md](AGENTS.md). [brand.json](brand.json) indexes assets, decisions, claims and the example.
- **Web:** copy the [player](examples/headline.html) with `examples/throughline.js` and its relative dependencies. See [both card themes](examples/card.html) and the social cover artboards for [Dawn](examples/cover.html) and [Night](examples/glass-cover.html).

Basie (BAY-see) is a nickname for your personal baseline. The name and Throughline direction are settled. See [the decision log](index.html#status) for provisional work. The product is still Hale. [Trademark clearance remains open](reference/name-check.md). This kit does not authorise publication or a rename.

## Validate without rebuilding

With Node 22+ and no packages, run `node scripts/check.mjs` in this folder. To inspect new work, run `node scripts/check-page.mjs <file-or-folder>`. Check the rendered pages as well.

## Change the kit

Before sharing a revision, bump `kit.version` in `src/brand.source.json`. The build versions local URLs so new pages won’t use stale icons, styles or movies. Keep those query strings when copying examples.

1. Edit `tokens/tokens.json` for colour, typography, spacing and timing. The headline switch is `headline.$extends`. Edit `src/brand.source.json` for the lens, trace, decisions and copy. Lettering, partner credit, symbols and templates live in `src/`. The calculation and fixture live together in `examples/`.
2. Run `node scripts/build.mjs`. It generates the pages, agent brief, JSON, CSS variables, SVGs and ASE library. No app changes.
3. Run `node scripts/render-png.mjs` to refresh icons, lettering, credits and social covers. Requires Chrome or Chromium; set `CHROME` to the executable if necessary.
4. **Only if the lens, lettering, artwork pigments, animation timing or renderer changes:** regenerate the artwork as described below, then repeat step 3 so the covers use the new posters.
5. Run `python3 scripts/package.py` (Python 3.9+ standard library). It refreshes the design download, runs validation, then writes `basie-brand-kit.zip` one directory up. `--assets` refreshes only the design download. The manifest excludes unrelated files.

The artwork ships ready to use. To regenerate it, `python3 scripts/render-throughline.py` uses a C++17 compiler, Pillow with WebP support, and FFmpeg with libx264 (on `PATH`, via `FFMPEG`, or supplied by `imageio-ffmpeg`). With `uv`, the tested Python environment is:

```sh
uv run --no-project --with imageio-ffmpeg --with 'Pillow==11.3.0' --python 3.12 python scripts/render-throughline.py
```

Render receipts in `src/` connect the artwork, PNGs and design download to their inputs. A failed freshness check says which output to rebuild. Do not edit receipts manually.

All fonts are local WOFF2 files under the SIL Open Font License 1.1. Keep the corresponding texts in `fonts/licences/` with the fonts.
