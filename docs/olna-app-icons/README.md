# Olna app icon proposal: three discs

A proposal only. The app still ships the icon in `ios/Hale/Assets.xcassets` and `public/icon.svg`, and the [brand guide](../brand.md) still says the icon stays as it is. Nothing here is wired into a build.

![The set at home-screen sizes, on light and dark](contact-sheet.png)

The mark is three flat discs, one for each part of a day in Olna:

- **Night**, the indigo disc. Sleep and recovery. `#5e6ad2`, the product's accent.
- **Day**, the warm disc. Movement. `#ff8a5c`, the pale heart hue in `public/brand.css`.
- **Now**, the light at the centre. Today, and the person it belongs to. `#ffd060`, the pale activity hue.

It also reads as the O of Olna. There are no gradients, shadows or highlights.

The geometry is one rule applied twice. Each disc is the one outside it divided by √2, so each has half its area. Each leans toward the upper left, and the thin side of each ring keeps the same proportion to its disc.

| File | Use |
| --- | --- |
| `olna-default` | The default appearance on iOS, a favicon, and any other use. |
| `olna-dark` | The dark appearance. The same mark on black. |
| `olna-tinted` | The tinted appearance on iOS 18 and later. Greys on black. |
| `olna-indigo` | An alternative. The tile itself is the night, in the indigo of the current icon, with two discs on it. |

Each has an SVG master and a 1024 by 1024 PNG. The SVGs are plain shapes and render the same everywhere. The PNGs are square and opaque, as iOS expects. iOS applies the corner mask itself.
