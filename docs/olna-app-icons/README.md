# Olna app icon proposal: Rings

A proposal only. The app still ships the icon in `ios/Hale/Assets.xcassets` and `public/icon.svg`, and the [brand guide](../brand.md) still says the icon stays as it is. Nothing here is wired into a build.

![The set at home-screen sizes, on light and dark](contact-sheet.png)

The mark is a set of growth rings: nested discs, each set a little toward the light, running from night indigo to a warm core. A life recorded a layer at a time. It also reads as the O of Olna. The colours are the sleep, heart and activity hues from `public/brand.css`.

| File | Use |
| --- | --- |
| `olna-default` | The default appearance on iOS, and any large use. |
| `olna-dark` | The dark appearance. The same mark on a near-black field. |
| `olna-tinted` | The tinted appearance on iOS 18 and later. Greyscale on black. |
| `olna-small` | Sizes of about 40 px and under, such as a favicon or the Settings row. Three rings and the core, with fuller steps. |

Each has an SVG master and a 1024 by 1024 PNG. The PNGs are square and opaque, as iOS expects. iOS applies the corner mask itself.

The SVGs use filters for blur and grain. Render them in a browser engine. Simpler SVG renderers may drop the lighting.
