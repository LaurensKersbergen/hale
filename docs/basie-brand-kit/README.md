# Basie · brand kit

![Basie — Your body left you a note. Daybreak peeks out of an envelope.](assets/share.png)

Open [index.html](index.html) locally from a checkout or the extracted kit. Click the envelope to read a sample morning note. Switch to Night for a different greeting. Farther down, drag Dayglass, use arrow keys for still views or press Escape to reset. The guide works offline, follows the system on reload and never connects to a health archive.

For [http://127.0.0.1:4489/](http://127.0.0.1:4489/) on a Mac, double-click **Open-Basie.command** or run `python3 Open-Basie.command` from this folder. It reuses the same guide if it is already running. Otherwise it starts a local server for this folder only. Leave the server window open; press Control-C there to stop it. Add `--no-browser` to run without opening a new tab.

- **Designers:** [Design exports](downloads/basie-assets.zip) include the logo, partner credit, Daybreak illustrations, both social covers, matched app icons, Adobe swatches, web fonts and tokens. See the [production reference](reference/spec.md) and [research behind the character](reports/How%20playful%20AI%20brands%20work.md).
- **Codex, Claude and other coding tools:** pass along this whole folder. Copy the brief in **For agents**. Start with [AGENTS.md](AGENTS.md); [CLAUDE.md](CLAUDE.md) imports it. [brand.json](brand.json) indexes the decisions, assets, interaction rules, copy and exact sample data.
- **Developers:** compare the [morning note](examples/morning.html), [compact card](examples/card.html) and [integration example](examples/integration.html). Each reads the same sample. Copy a page with its relative dependencies. The [introduction](examples/headline.html) uses `examples/dayglass.js`. The [letter](examples/cover.html) and [glass](examples/glass-cover.html) artboards are the sources of the social PNGs.

**Basie (BAY-see)** is a nickname for your personal baseline. The name, one-line flower, Dawn palette and Geist are settled. The optical cuts, lettering, headline typography, supporting colours and character are proposals. The product is still Hale. [Trademark clearance is open](reference/name-check.md); no public launch or rename is authorised by this kit.

## Validate without rebuilding

With Node 22+ and no packages, run `node scripts/check.mjs` in this folder. To inspect new work, run `node scripts/check-page.mjs <file-or-folder>`. Always review the actual rendering as well.

## Change the kit

Before sharing a revision, bump `kit.version` in `src/brand.source.json`. The build adds it to asset URLs so a browser cannot combine a new guide with old icons, styles or motion frames. Keep those query strings when copying the examples.

1. Edit `tokens/tokens.json` for colour, type, spacing and timing. The headline switch is `headline.$extends`. Edit `src/brand.source.json` for geometry, decisions, sample data and language. The drawings are in `src/wordmark.json`, `src/credit.json`, `src/symbols.json` and `src/daybreak.mjs`. The character uses the dot from the wordmark. The templates in `src/` control the guide, note, integration, covers and written handoff.
2. Run `node scripts/build.mjs`. This produces the pages, agent files, JSON, styles, vectors and ASE library. It never touches Hale.
3. **Only for a change to Dayglass or Shore**, regenerate the relevant artwork with `python3 scripts/render-glass.py` (C++17 compiler, Python 3.9+ and Pillow with WebP support) or `python3 scripts/render-shore.py` (same Python and Pillow). Daybreak and the letters are generated in step 2. The shipped art is ready to use. The checked renders used Pillow 11.3.0.
4. Run `node scripts/render-png.mjs` after changing the version, a logo, icon, character, cover, font or any CSS used in the covers. Requires Chrome or Chromium; set `CHROME` to the executable if needed.
5. Run `python3 scripts/package.py` (Python 3.9+ standard library). It refreshes the asset pack, runs validation, then writes a fresh `basie-brand-kit.zip` in the parent directory. `--assets` refreshes only the local design download. The manifest excludes unrelated files.

Render receipts in `src/` connect artwork, PNGs and the download to their inputs. A failed freshness check tells you which output needs rebuilding. Do not hand-edit receipts.

All fonts are local WOFF2 files under the SIL Open Font License 1.1. Keep the corresponding texts in `fonts/licences/` with the fonts.
