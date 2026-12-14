#!/usr/bin/env python3
"""Draw the two editions of the shoreline using the same contours and ink grain."""

import hashlib
import json
from math import exp
from pathlib import Path
from random import Random

from PIL import Image, ImageChops, ImageColor, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
TOKENS = json.loads((ROOT / "tokens/tokens.json").read_text())
KEYS = "milk ink card dusk icon-mid rose straw apricot ember night night-card".split()
COLOURS = {n: TOKENS["color"][n]["$value"]["hex"] for n in KEYS}
milk, ink, paper, dusk, lilac, rose, straw, apricot, ember, night, plum = (
    ImageColor.getrgb(v) for v in COLOURS.values()
)


def mix(a, b, k):
    return tuple(round(x + k * (y - x)) for x, y in zip(a, b))


def ramp(stops, y):
    for (lo, colour), (hi, other) in zip(stops, stops[1:]):
        if y <= hi:
            return mix(colour, other, (y - lo) / (hi - lo))
    return stops[-1][1]


def light(page, colour, x, y, rx, ry, strength):
    # Taper all the way to zero at the edge of an ellipse.
    mask = Image.new("L", (256, 256))
    mask.putdata([
        round(255 * strength * max(0, 1 - ((i-127.5)**2 + (j-127.5)**2)/127**2)**2.3)
        for j in range(256) for i in range(256)
    ])
    mask = mask.resize((2 * rx, 2 * ry), Image.Resampling.BICUBIC)
    page.paste(colour, (x - rx, y - ry, x + rx, y + ry), mask)


def peaks(controls, seed, rough, width, height):
    # Subdivide a hand-composed skyline. Each successive octave has less relief.
    rng = Random(seed)
    ridge = [(round(x * width), round(y * height)) for x, y in controls]
    until = max(x1 - x0 for (x0, _), (x1, _) in zip(ridge, ridge[1:]))
    while until >= 2:
        new = []
        for (x, y), (s, t) in zip(ridge, ridge[1:]):
            new.append((x, y))
            if s - x > 1:
                offset = rng.gauss(0, 1) * rough * (s - x) ** 0.72
                new.append(((x + s) // 2, round((y + t) / 2 + offset)))
        ridge = new + [ridge[-1]]
        until = (until + 1) // 2
    return ridge


# The far rim, the shoulders of the inlet and two bits of land close to the viewer.
RIDGES = [
    ([(0,.42),(.09,.54),(.15,.586),(.25,.56),(.32,.517),(.535,.61),(.69,.40),(.74,.37),(.85,.447),(.925,.324),(1,.31)], .636, .31),
    ([(0,.45),(.095,.53),(.23,.612),(.31,.564),(.44,.634),(.64,.54),(.72,.502),(.81,.428),(.87,.447),(1,.276)], .646, .32),
    ([(0,.503),(.07,.555),(.165,.62),(.247,.652),(.416,.677)], .676, .235),
    ([(.584,.675),(.73,.616),(.82,.535),(.92,.522),(1,.413)], .674, .29),
    ([(0,.586),(.058,.628),(.109,.692),(.159,.714),(.186,.739)], .737, .315),
    ([(.66,.751),(.789,.672),(.86,.641),(.941,.54),(1,.527)], .751, .3),
    ([(0,.715),(.052,.737),(.102,.8),(.153,.81),(.26,.881)], .879, .21),
    ([(.728,.875),(.80,.817),(.849,.756),(.92,.701),(1,.626)], .876, .33),
    ([(0,.803),(.059,.866),(.1,.866),(.155,.928),(.273,1.013)], 1.01, .33),
    ([(.62,1.04),(.782,.966),(.875,.895),(.931,.87),(.969,.797),(1,.78)], 1.05, .225),
]


def paint(dark, portrait):
    # For a story, lift the horizon and open up the water for the briefing.
    W, H = (1080, 1920) if portrait else (2400, 1120)
    sky_height = 810 if portrait else H
    SUN = round(W * (.21 if portrait else .177))
    EDGE = round(sky_height * .636)
    page = Image.new("RGB", (W, H))
    draw = ImageDraw.Draw(page)
    if dark:
        sky = [(0, mix(night, dusk, .13)), (.265, mix(ink, dusk, .37)),
               (.54, mix(dusk, lilac, .3)), (.636, mix(rose, lilac, .55))]
        lake = [(0, mix(dusk, lilac, .33)), (.35, mix(dusk, ink, .36)), (1, mix(plum, dusk, .32))]
        lands = [mix(dusk, ink, k) for k in (.27, .43, .51, .56, .66, .72, .84, .86, .92, .95)]
    else:
        sky = [(0, mix(dusk, milk, .16)), (.215, mix(mix(lilac, dusk, .43), milk, .49)),
               (.40, mix(milk, apricot, .36)), (.57, mix(straw, apricot, .35)), (.636, apricot)]
        lake = [(0, mix(rose, milk, .54)), (.43, mix(straw, rose, .28)), (1, mix(rose, dusk, .6))]
        lands = [mix(rose, milk, .31), mix(rose, dusk, .32), mix(apricot, rose, .63),
                 mix(rose, dusk, .57), mix(ember, apricot, .69), mix(rose, ink, .28),
                 mix(rose, ink, .42), mix(dusk, ink, .54), mix(rose, ink, .71), mix(dusk, ink, .76)]
    for y in range(H):
        draw.line((0, y, W, y), fill=ramp(sky, y / sky_height) if y <= EDGE
                  else ramp(lake, (y - EDGE) / (H - EDGE)))
    cy = round(sky_height * (.35 if dark else .452))
    r = round(sky_height * (.061 if dark else .09))
    light(page, dusk if dark else paper, SUN, cy, 1400, 1030, .31 if dark else .63)
    light(page, lilac if dark else straw, SUN, cy, 605, 575, .21 if dark else .43)
    if dark:
        rng = Random(12)
        for _ in range(120 if portrait else 318):
            x, y = rng.randrange(W), rng.randrange(int(.48 * sky_height))
            if (x - SUN) ** 2 + (y - cy) ** 2 < (r * 1.15) ** 2:
                continue
            k = rng.uniform(.15, .76)
            size = rng.choice((.65, .9, 1.25, 1.85))
            draw.ellipse((x-size, y-size, x+size, y+size), fill=mix(page.getpixel((x, y)), milk, k))
    else:
        # Horizontal trails in the high haze.
        veil = Image.new("L", (W, H))
        clouds = ImageDraw.Draw(veil)
        rng = Random(5)
        for x, y, scale in [(195, .31, .79), (906, .242, .27), (2076, .191, .9), (1646, .34, .44)]:
            for _ in range(90):
                cx = int(x + rng.gauss(0, 239) * scale)
                py = int(y * sky_height + (cx-x)*.014 - abs(rng.gauss(0, 16)) * scale)
                rx = rng.randint(16, 163)
                clouds.ellipse((cx-rx, py-3, cx+rx, py+3), fill=rng.randrange(18, 113))
        page.paste(paper, (0, 0, W, H), veil.filter(ImageFilter.GaussianBlur(10)))
    light(page, paper, SUN, cy, 368, 358, .23 if dark else .8)
    orb = Image.new("L", (W, H))
    circle = ImageDraw.Draw(orb)
    circle.ellipse((SUN-r, cy-r, SUN+r, cy+r), fill=255)
    if dark:
        circle.ellipse((SUN-.5*r, cy-1.25*r, SUN+1.26*r, cy+.51*r), fill=0)
    page.paste(paper, (0, 0, W, H), orb.filter(ImageFilter.GaussianBlur(1.15)))

    # A broken column of reflected light. Fine ripples near the horizon, long ones near shore.
    rng = Random(97)
    sparkle = Image.new("L", (W, H))
    gloss = ImageDraw.Draw(sparkle)
    for _ in range(5700):
        p = rng.random()
        x = round(SUN + rng.gauss(0, (59 + 152*p) * (.67 if dark else 1)))
        y = round(EDGE + p * (H-EDGE))
        length = rng.randint(2, int(16 + 86 * p))
        transparency = (.52 if dark else 1) * (1 - .83*p)
        gloss.line((x-length, y, x+length, y), fill=round(rng.uniform(.09,1) * 255 * transparency),
                   width=1 + round(rng.random() * p * 4))
    page.paste(paper, (0, 0, W, H), sparkle.filter(ImageFilter.GaussianBlur(1.1)))
    for _ in range(11028):
        x, y = rng.randrange(W), rng.randrange(EDGE, H)
        p = (y-EDGE) / (H-EDGE)
        c = mix(page.getpixel((x, y)), rng.choice([ink, milk]), rng.random() * .115)
        draw.line((x, y, x + rng.randint(4, round(50 + p*126)), y), fill=c, width=1 + round(p))
    for i, ((points, base, roughness), colour) in enumerate(zip(RIDGES, lands)):
        mask = Image.new("L", (W, H))
        if portrait and i >= 6:
            # An extra reach of lake rather than an enlarged crop.
            step = (.24, .58, 1.48, 1.4)[i - 6]
            points = [(x, y + step) for x, y in points]
            base += step
        bottom = round(base * sky_height)
        crest = [(x, min(y, bottom)) for x, y in peaks(points, i+24, roughness, W, sky_height)]
        ImageDraw.Draw(mask).polygon([(crest[0][0],bottom), *crest, (crest[-1][0],bottom)], fill=255)
        band = Image.new("RGB", (W,H), colour)
        shade = ImageDraw.Draw(band)
        top = min(y for x,y in crest)
        for y in range(top, bottom):
            haze = ((y - top) / max(1,bottom-top)) ** 1.75
            shade.line((0,y,W,y), fill=mix(colour, lilac if dark else straw, haze*(.10 if dark else .30)))
        if not dark:
            light(band, straw, SUN, cy+80, 620, 466, .59 if i < 3 else .19)
        page.paste(band, (0,0), mask.filter(ImageFilter.GaussianBlur(2.4 if i < 3 else .85)))
        if 1 < i < 8:
            # Soft reflections are shorter and lighter than the ridges.
            for y in range(1,76):
                cover = mask.crop((0,bottom-y*2,W,bottom-y*2+1))
                opacity = (.27 + .1*rng.random()) * exp(-y / 24)
                trail = round(rng.gauss(0, 11))
                page.paste(colour, (trail,bottom+y,W+trail,bottom+y+1), cover.point(lambda v:v*opacity))

    # The same restrained, monochrome grain in both exposures.
    grain = Image.frombytes("L", (W,H), Random(38).randbytes(W*H))
    grain = grain.point(lambda v: round(128+(v-127.5)*.057)).convert("RGB")
    return ImageChops.add(page, grain, offset=-128)


if __name__ == "__main__":
    outputs = ["scripts/render-shore.py"]
    for mode in ("dawn", "night"):
        for suffix in ("", "-portrait"):
            file = f"assets/shore-{mode}{suffix}.webp"
            paint(mode == "night", bool(suffix)).save(ROOT / file, quality=91, method=6)
            print(f"Wrote {file}")
            outputs.append(file)
    receipt = {
        "colours": COLOURS,
        "sha256": {n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in outputs},
    }
    (ROOT / "src/shore.json").write_text(json.dumps(receipt, indent=2) + "\n")
