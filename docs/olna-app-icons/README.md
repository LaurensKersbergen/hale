# Olna app icon proposals

Proposals only. The app still ships the icon in `ios/Hale/Assets.xcassets` and `public/icon.svg`, and the [brand guide](../brand.md) still says the icon stays as it is. Nothing here is wired into a build.

![The directions at home-screen sizes, on light and dark](contact-sheet.png)

These replace the heartbeat line with a new mark. Both read as the O of Olna.

| File | Direction |
| --- | --- |
| `olna-rings-dusk` | Growth rings. Nested discs, each set a little toward the light, running from night indigo to a warm core. A life recorded a layer at a time. Uses the sleep, heart and activity hues from `public/brand.css`. |
| `olna-rings-indigo` | The same mark on the product's indigo `#5e6ad2`, lightening to a white core. |
| `olna-daybreak` | First light on the rim of a dark sphere. Thin where the night is, full where the day comes in. |

Each direction has an SVG master and a 1024 by 1024 PNG. The PNGs are square and opaque, as iOS expects. iOS applies the corner mask itself.

The SVGs use filters for blur and grain. Render them in a browser engine. Simpler SVG renderers may drop the lighting.
