# The Olna app icon

The app icon is a clover with one colour in each lobe: amber, ember, rose and violet. Each lobe stands for one of the four pillars Olna covers today (sleep, cardio, strength and recovery), and the four together make one whole.

| File | Used for |
| --- | --- |
| `olna-quarters.svg`, `olna-quarters-1024.png` | The iPhone app icon (`ios/Hale/Assets.xcassets/AppIcon.appiconset/icon-1024.png`) |
| `olna-quarters-small.svg`, `olna-quarters-small-1024.png` | Small sizes: deeper colour that runs closer to the rim and a firmer edge. The favicon and the mark in the web app (`public/icon.svg`, `landing/favicon.svg`) are this drawing with rounded corners and without the grain. The clover inside the iPhone app (`ios/Hale/Clover.swift`) is drawn in code after this one, without the plate, so that its colours can move |

## Construction

The clover is drawn on Apple's icon grid: cells of 128 px on the 1024 px canvas, two diagonals and circles of radius 410, 256 and 102. Its lobes are four circles of radius 192 (one and a half cells), centred on the diagonals, each touching the outer circle from inside. The grid in the sheet is Apple's `appicongrid.ios.svg` from Icon Composer; that file is not stored here.

![The clover's construction, and both drawings under Apple's icon grid](quarters-construction-grid.png)

![The drawings from 120 px down to 29 px](quarters-small-sizes.png)

The left group in the size sheet is a softer blend that we did not adopt.
