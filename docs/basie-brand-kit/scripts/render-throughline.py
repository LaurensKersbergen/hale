#!/usr/bin/env python3
"""Rebuild the Throughline artwork. See README for the optional render toolchain."""
import ctypes
import functools
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from PIL import Image, ImageColor, ImageDraw, ImageOps

ROOT = Path(__file__).resolve().parents[1]
BRAND = json.loads((ROOT / "brand.json").read_text())
ART = BRAND["artwork"]
MARK = BRAND["mark"]
STATES = BRAND["character"]["states"]
FPS = ART["fps"]
COUNT = round(FPS * ART["durationMs"] / 1000)
PALETTE = {item["name"]: item["hex"] for item in BRAND["colours"]}
# Same order as Paint in throughline.cpp, independent of the JSON key order.
PIGMENTS = ("ink", "milk", "straw", "dusk", "apricot", "sun", "coral", "icon-mid", "night", "night-card")
COLOURS = {name: PALETTE[name] for name in PIGMENTS}
LANCZOS = Image.Resampling.LANCZOS
INPUTS = [
    "scripts/throughline.cpp", "scripts/render-throughline.py",
    "assets/wordmark-ink.png", "assets/wordmark-milk.png",
]


def load_renderer(folder):
    so = folder / "throughline.so"
    subprocess.run([
        os.getenv("CXX", "c++"), "-std=c++17", "-O3", "-ffast-math", "-fPIC",
        "-pthread", "-shared", ROOT / INPUTS[0], "-o", so,
    ], check=True)
    render = ctypes.CDLL(str(so)).render
    render.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p]
    render.restype = None
    return render


@functools.lru_cache(maxsize=6)
def counter(radius):
    """Supersample the very same closed two-sided counter used in the SVG."""
    size = 2 * math.ceil(radius * .62)
    scale = 8
    mask = Image.new("L", (size * scale, size * scale))
    points = []
    start, *curves = MARK["halfTrace"]
    for sign in (1, -1):
        origin = start
        for segment in curves:
            for i in range(100):
                t = i / 100
                u = 1-t
                xy = [u**3 * origin[d] + 3*t*u*u * segment[d] +
                      3*t*t*u * segment[d+2] + t**3 * segment[d+4] for d in range(2)]
                points.append(tuple(round((size/2 + sign * radius * v) * scale) for v in xy))
            origin = segment[4:]
    ImageDraw.Draw(mask).polygon(points, fill=255)
    # A slight reflection at the crest, independent of time and theme.
    ink, coral = (ImageColor.getrgb(PALETTE[key]) for key in ("ink", "coral"))
    warm = tuple(round(a*.73 + b*.27) for a, b in zip(ink, coral))
    fade = Image.linear_gradient("L").resize((size, size))
    colour = ImageOps.colorize(fade, warm, ink, blackpoint=68, whitepoint=176)
    return colour, mask.resize((size, size), LANCZOS)


@functools.lru_cache(maxsize=6)
def wordmark(night, height):
    with Image.open(ROOT / INPUTS[3 if night else 2]) as image:
        return image.resize((round(height * image.width / image.height), height), LANCZOS)


def ease(a, b, t):
    x = max(0, min(1, (t-a)/(b-a)))
    return x**3 * (10 + x * (6*x - 15))


def frame(render, paint, phase, size, night=False, cutout=False):
    width, height = size
    # A beat on each carrier and a longer hold on the line without a carrier.
    t = phase * 9
    watch, phone, app = ease(.84, 1.76, t), ease(2.34, 3.28, t), ease(3.93, 4.91, t)
    returning = t > 6.7
    fold = ease(5.60, 6.54, t)
    opening = ease(7.10, 8.18, t)
    opacity = 1-ease(5.88, 6.46, t)+ease(7.1, 7.9, t)
    zoom = .60 + .4*opening + .03*math.sin(opening*math.pi) if returning else 1
    radius = height * (.47 if cutout else .245)
    centre = round(height * (.5 if cutout else .452))
    settings = (ctypes.c_float * 13)(
        phase, watch-phone, phone-app, 0 if returning else app, opacity,
        0 if returning else fold, zoom, radius, centre, night, cutout, MARK["lobe"], MARK["notch"],
    )
    raw = ctypes.create_string_buffer(width * height * 4)
    render(raw, width, height, settings, paint)
    image = Image.frombytes("RGBA", size, raw.raw)
    colour, mask = counter(radius)
    image.paste(colour, (width//2-mask.width//2, centre-mask.height//2), mask)
    name = 1 - ease(.68, 1.2, t) + ease(7.6, 8.32, t)
    if name and not cutout:
        label = wordmark(night, round(height*.071))
        alpha = label.getchannel("A").point(lambda x: round(x*name))
        image.paste(label, ((width-label.width)//2, round(height*(.781+.008*(1-name)))), alpha)
    return image


def stills(render, paint, folder):
    lens = frame(render, paint, 0, (2560, 2560), cutout=True).resize((1600, 1600), LANCZOS)
    lens.save(folder / ART["lens"])
    for theme in ("dawn", "night"):
        night = theme == "night"
        still = frame(render, paint, 0, (3840, 2160), night).convert("RGB")
        still.resize((2560, 1440), LANCZOS).save(folder / ART[theme]["print"])
        still.resize((1600, 900), LANCZOS).save(folder / ART[theme]["poster"], quality=96, method=6)
        for state in STATES:
            phase = state["atMs"] / ART["durationMs"]
            still = frame(render, paint, phase, (2560, 1440), night).convert("RGB")
            still.resize((1600, 900), LANCZOS).save(folder / state["files"][theme], quality=95, method=6)


def film(render, paint, folder, theme):
    encoder = os.environ.get("FFMPEG") or shutil.which("ffmpeg")
    if not encoder:
        import imageio_ffmpeg
        encoder = imageio_ffmpeg.get_ffmpeg_exe()
    movie = folder / ART[theme]["film"]
    args = [
        encoder, "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", "2560x1440",
        "-r", str(FPS), "-i", "pipe:0", "-an", "-c:v", "libx264", "-threads", "5",
        "-vf", "scale=1920:1080:flags=lanczos:out_color_matrix=bt709", "-pix_fmt", "yuv420p",
        "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
        "-crf", "16", "-preset", "medium", "-g", str(FPS), "-movflags", "+faststart", movie,
    ]
    small = []
    with subprocess.Popen(args, stdin=subprocess.PIPE) as writer:
        for i in range(COUNT):
            image = frame(render, paint, i/COUNT, (2560, 1440), theme == "night")
            writer.stdin.write(image.tobytes())
            if theme == "dawn" and i % 2 == 0:
                small.append(image.convert("RGB").resize((960, 540), LANCZOS))
        writer.stdin.close()
        if writer.wait():
            raise RuntimeError(f"Could not encode {movie.name}")
    # Decode the entire film before replacing a known-good export.
    subprocess.run([encoder, "-v", "error", "-xerror", "-i", movie, "-f", "null", "-"], check=True)
    if small:
        times = [round(i*ART["durationMs"]/len(small)) for i in range(len(small)+1)]
        small[0].save(folder / ART["animation"], save_all=True, append_images=small[1:],
                      duration=[b-a for a, b in zip(times, times[1:])], loop=1, quality=93, method=4)
    print(f"{theme}: {COUNT} frames at {FPS} fps", flush=True)


def main():
    paint = (ctypes.c_float * (3*len(PIGMENTS)))(*(v/255 for col in COLOURS.values()
                                                  for v in ImageColor.getrgb(col)))
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        folder = Path(temp)
        (folder / "assets").mkdir()
        render = load_renderer(folder)
        stills(render, paint, folder)
        for mode in ("dawn", "night"):
            film(render, paint, folder, mode)
        paths = [item["path"] for item in BRAND["files"] if item["path"].startswith("assets/throughline")]
        for path in paths:
            if not (folder / path).stat().st_size:
                raise ValueError(f"Empty render: {path}")
        for path in paths:
            (folder / path).replace(ROOT / path)
    receipt = {
        "shape": {k: MARK[k] for k in ("lobe", "notch", "halfTrace")},
        "durationMs": ART["durationMs"], "fps": FPS, "colours": COLOURS,
        "stills": {state["id"]: state["atMs"] for state in STATES},
        "sha256": {f: hashlib.sha256((ROOT / f).read_bytes()).hexdigest() for f in INPUTS + paths},
    }
    (ROOT / "src/artwork.json").write_text(json.dumps(receipt, indent=2) + "\n")


if __name__ == "__main__":
    main()
