#!/usr/bin/env python3
"""Optional. Rebuild Dayglass with a C++17 compiler and Pillow with WebP support."""

import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "scripts/glass.cpp"
BRAND = json.loads((ROOT / "src/brand.source.json").read_text())
TOKENS = json.loads((ROOT / "tokens/tokens.json").read_text())
ART = BRAND["artwork"]
PIGMENTS = [TOKENS["color"][key]["$value"]["hex"] for key in ART["pigments"]]
TURN = TOKENS["motion"]["turn"]["$value"]
CURVE = BRAND["mark"]["a"]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def render(executable, size, samples, angle):
    raw = subprocess.check_output([
        executable, str(size), str(samples), str(CURVE), str(angle),
        *(colour[1:] for colour in PIGMENTS),
    ])
    image = Image.frombytes("RGBA", (size, size), raw)
    x0, y0, x1, y1 = image.getbbox()
    # A centred view can still clip when the hand reaches the edge.
    if min(x0, y0, size - x1, size - y1) < math.ceil(size * ART["travelFraction"]) + 2:
        raise ValueError(f"Insufficient drag clearance at angle {angle}")
    return image


def main():
    cols, rows, tile = ART["columns"], ART["rows"], ART["frameSize"]
    count = cols * rows
    middle = count // 2
    if not middle or count % 2 == 0 or TURN["unit"] != "ms":
        raise ValueError("Use an odd number of views with a central poster and a duration in ms")
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / "glass"
        subprocess.run([
            os.getenv("CXX", "c++"), "-O3", "-std=c++17", "-pthread", SOURCE, "-o", exe,
        ], check=True)
        poster = render(exe, 1600, 3, 0)
        poster.save(ROOT / ART["print"], compress_level=9)
        poster.resize((880, 880), Image.Resampling.LANCZOS).save(
            ROOT / ART["poster"], quality=95, method=6,
        )
        frames = []
        atlas = Image.new("RGBA", (tile * cols, tile * rows))
        for i in range(count):
            frame = render(exe, tile, 2, (i - middle) / middle)
            frames.append(frame)
            atlas.paste(frame, ((i % cols) * tile, (i // cols) * tile))
            if (i + 1) % cols == 0:
                print(f"{i + 1}/{count} views", flush=True)
        atlas.save(ROOT / ART["frames"], quality=89, method=5)
        # The atlas is linear in angle. Only a tap or the native WebP plays
        # the timed sweep, from the poster to both sides and back to rest.
        steps = max(1, round(TURN["value"] / 16))
        times = [round(i * TURN["value"] / steps) for i in range(steps + 1)]
        sweep = []
        for t in times:
            p = math.pi * t / TURN["value"]
            angle = math.sin(2 * p) * math.sin(p)
            frame = Image.new("RGBA", (tile, tile))
            offset = round(tile * ART["travelFraction"] * angle)
            frame.paste(frames[round(middle * (1 + angle))], (offset, 0))
            sweep.append(frame)
        sweep[0].save(
            ROOT / ART["animation"], save_all=True, append_images=sweep[1:],
            loop=1, duration=[b - a for a, b in zip(times, times[1:])] + [0], quality=90, method=5,
        )
    receipt = {
        "a": CURVE, "pigments": PIGMENTS, "durationMs": TURN["value"],
        "atlas": [cols, rows, tile],
        "travelFraction": ART["travelFraction"],
        "sha256": {name: digest(ROOT / name) for name in [
            "scripts/glass.cpp", "scripts/render-glass.py",
            ART["print"], ART["poster"], ART["frames"], ART["animation"],
        ]},
    }
    (ROOT / "src/artwork.json").write_text(json.dumps(receipt, indent=2) + "\n")
    print("Dayglass: poster, master, motion, atlas and receipt ready.")


if __name__ == "__main__":
    main()
