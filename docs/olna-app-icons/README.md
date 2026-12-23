# Olna app icon proposals

Proposals only. The app still ships the icon in `ios/Hale/Assets.xcassets` and `public/icon.svg`, and the [brand guide](../brand.md) still says the icon stays as it is. Nothing here is wired into a build.

![All directions at home-screen sizes, on light and dark](contact-sheet.png)

Every direction keeps the existing pulse from `public/icon.svg`, with the same proportions on the same grid. The line becomes a lit, rounded rod, and the indigo `#5e6ad2` stays the anchor colour.

| File | Direction |
| --- | --- |
| `olna-indigo` | The current icon, relit. The same indigo field and white pulse, with depth. The closest to what ships today. |
| `olna-dusk` | A night field. The pulse runs through the sleep, heart and activity hues from `public/brand.css`. Suits the dark appearance. |
| `olna-daylight` | A paper field with the pulse in indigo. |
| `olna-memory` | Today's pulse in front, earlier days receding behind it. |
| `olna-orbit` | The O of Olna as a glass ring around the pulse. |
| `olna-tinted` | Greyscale on black, for the tinted appearance on iOS 18 and later. |

Each direction has an SVG master and a 1024 by 1024 PNG. The PNGs are square and opaque, as iOS expects. iOS applies the corner mask itself.

A natural set for iOS is `olna-indigo` for the default appearance, `olna-dusk` for dark and `olna-tinted` for tinted.

The SVGs use filters for blur and grain. Render them in a browser engine. Simpler SVG renderers may drop the lighting.
