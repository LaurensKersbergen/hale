#!/usr/bin/env python3
"""Create clean, repeatable archives using only the manifest, never the workspace."""

import argparse
import hashlib
import json
from datetime import date
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
BRAND = json.loads((ROOT / "brand.json").read_text())
DATE = date.fromisoformat(BRAND["kit"]["date"])
PACK = "downloads/basie-assets.zip"
RECEIPT = "src/bundle.json"
LAUNCHER = "Open-Basie.command"
FILES = [item["path"] for item in BRAND["files"]]
if len(FILES) != len(set(FILES)) or any(
    Path(f).is_absolute() or ".." in Path(f).parts or not (ROOT / f).resolve().is_relative_to(ROOT)
    for f in FILES
):
    raise ValueError("Manifest paths must be unique and inside the kit")


def archive(target, folder, paths, extras=None):
    """Finish and verify a new file before replacing the previous working handoff."""
    target.parent.mkdir(parents=True, exist_ok=True)
    extras = extras or {}
    with tempfile.TemporaryDirectory(dir=target.parent) as staging:
        temp = Path(staging) / target.name
        with ZipFile(temp, "w") as out:
            for name in sorted([*paths, *extras]):
                info = ZipInfo(f"{folder}/{name}", (DATE.year, DATE.month, DATE.day, 0, 0, 0))
                info.create_system = 3
                info.external_attr = (0o100755 if name == LAUNCHER else 0o100644) << 16
                compressed = name.endswith((".webp", ".mp4", ".png", ".woff2", ".zip"))
                info.compress_type = ZIP_STORED if compressed else ZIP_DEFLATED
                out.writestr(info, extras[name] if name in extras else (ROOT / name).read_bytes())
        with ZipFile(temp) as saved:
            if len(saved.namelist()) != len(paths) + len(extras) or saved.testzip():
                raise ValueError(f"Could not verify {target.name}")
            for name in paths:
                if saved.read(f"{folder}/{name}") != (ROOT / name).read_bytes():
                    raise ValueError(f"{name} changed during packaging")
        temp.replace(target)
    print(f"{target.name} · {len(paths) + len(extras)} entries · {target.stat().st_size:,} bytes", flush=True)


def design_pack():
    # The master is identical to mark-ink.svg. Keep one copy in the design download.
    paths = [p for p in FILES if p != BRAND["mark"]["master"]["file"] and (
        p.startswith(("assets/", "fonts/")) or p in {"tokens/tokens.json", "tokens/fonts.css", "tokens/tokens.css"}
    )]
    art = BRAND["artwork"]
    note = f"""Basie · {BRAND['kit']['version']} · Design exports

{BRAND['idea']['line']['text']}
{BRAND['character']['origin']}

{BRAND['name']['origin']} Say {BRAND['name']['say']}.
{BRAND['name']['writing']}
The product is still named Hale. Trademark clearance is open.
Do not publish or rename the product without approval.

Light backgrounds: ink. Dark backgrounds: milk. Keep a quarter of the
mark's box height clear on all sides. Use the compact mark at 16–23px
and regular from 24px. Keep the supplied lettering and dot together.
Minimum widths: {BRAND['lockup']['minWidthPx']}px for the lockup, {BRAND['attribution']['minWidthPx']}px for the partner credit.
Keep fill-rule="evenodd" so the opening stays transparent. Inline the
currentColor SVGs. Keep each symbol with its label. Use the square PNGs
for the app and rounded SVGs for previews. Only the field changes between
Dawn and Night; never resize the lens independently.

For web projects keep fonts/ and tokens/ side by side. Headlines:
{BRAND['type']['headline']['name']} {BRAND['type']['headline']['weight']}, with true italic. Text, UI and numbers: Geist.
Licence texts accompany the WOFF2 files. Import assets/basie.ase for the
swatches, or use tokens/tokens.json for exact values and roles.

Throughline · {art['durationMs'] // 1000} seconds · silent 1080p · {art['fps']} fps
Dawn:  {art['dawn']['poster']} + {art['dawn']['film']}
Night: {art['night']['poster']} + {art['night']['film']}
{BRAND['character']['motion']}
{art['use']}
The PNGs for covers are {art['dawn']['print']} and {art['night']['print']}.
The cutout is {art['lens']}. The social covers are assets/share.png
(Dawn) and assets/share-glass.png (Night), both 1200 × 630.

Use the full basie-brand-kit, not these exports alone, for Codex or Claude.
"""
    archive(ROOT / PACK, "basie-assets", paths, {"README.txt": note.encode()})
    inputs = [*paths, PACK, "scripts/package.py", "src/brand.source.json"]
    hashes = {p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in inputs}
    (ROOT / RECEIPT).write_text(json.dumps({"sha256": hashes}, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", action="store_true", help="Only refresh the guide's design download")
    args = parser.parse_args()
    design_pack()
    if not args.assets:
        subprocess.run(["node", "scripts/check.mjs"], cwd=ROOT, check=True)
        launcher = ROOT / LAUNCHER
        if not launcher.stat().st_mode & 0o100:
            launcher.chmod(launcher.stat().st_mode | 0o100)
        archive(ROOT.parent / "basie-brand-kit.zip", "basie-brand-kit", FILES)
