# Olna app icon proposal: Rings

A proposal only. The app still ships the icon in `ios/Hale/Assets.xcassets` and `public/icon.svg`, and the [brand guide](../brand.md) still says the icon stays as it is. Nothing here is wired into a build.

![The set at home-screen sizes, on light and dark](contact-sheet.png)

The mark has three discs, one for each part of a day in Olna:

- **Night**, the indigo disc. Sleep and recovery.
- **Day**, the warm disc. Movement, from the heart hue to the activity hue.
- **Now**, the light at the centre. Today, and the person it belongs to.

Each disc sits toward the light, so the rings are thin on one side and full on the other, the way growth rings are. It also reads as the O of Olna. The colours come from `public/brand.css`.

The geometry is one rule applied twice. Each disc is the one outside it divided by √2, so each has half its area. The thin side of each ring keeps the same proportion to its disc.

| File | Use |
| --- | --- |
| `olna-default` | The default appearance on iOS, and any large use. |
| `olna-dark` | The dark appearance. The same mark on a near-black field. |
| `olna-tinted` | The tinted appearance on iOS 18 and later. Greyscale on black. |
| `olna-two` | An alternative with the day disc removed: a light in the night. |

Each has an SVG master and a 1024 by 1024 PNG. The PNGs are square and opaque, as iOS expects. iOS applies the corner mask itself.

The SVGs use filters for blur and grain. Render them in a browser engine. Simpler SVG renderers may drop the lighting.
