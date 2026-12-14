# {{name.value}} · production reference

{{kit.version}} · {{kit.dateWords}}. {{GEN}}
Start with AGENTS.md. Paths below are relative to the kit root.

## Identity

{{name.origin}} Pronounced **{{name.say}}**. {{name.writing}} {{name.product}} See [name and clearance notes](name-check.md) before commissioning public work.

{{S.mark.description}} {{S.mark.usage.minSizeText}} {{S.mark.usage.clearSpaceText}}

Regular: {{mark.stroke}} on {{mark.grid}}. Compact: {{mark.compact.stroke}} on {{mark.grid}}. {{S.mark.line}}

`{{S.mark.formula}}`. {{S.mark.radiusRule}} {{md.donts}}.

{{S.wordmark.note}} {{S.lockup.note}}

{{S.appIcon.note}} {{S.favicon.note}}

## A hello, then the facts

{{S.voice.principle}} {{S.character.origin}} Every Daybreak pose uses `dot.path` from `src/wordmark.json`. Only the illustration enlarges the dot. The mark and the lettering stay intact.

- **Invitation:** `assets/letter-dawn.svg` and `assets/letter-night.svg`. The envelope tilts, the seal stays upright.
- **Daybreak:** {{S.character.states.0.title}} for the invitation, {{S.character.states.1.title}} for opening the sample, {{S.character.states.2.title}} for the dark theme. Use the matching `assets/daybreak-*.svg` or transparent PNG. {{S.character.use}}
- **Motion:** {{S.character.motion}} Use `--basie-motion-rise` with a fast start and gentle stop. In the guide, the horizon clips the moving layer. [The standalone note](../examples/morning.html) works without script.
- **Partners:** use `assets/powered-by-basie-ink.svg` or `assets/powered-by-basie-milk.svg` from {{S.attribution.minWidthPx}}px. For a connection action, write “{{S.voice.partner.action}}”. {{S.voice.partner.use}} See [the integration example](../examples/integration.html).

The personal note and partner example are two ways to read `brand.json` → `demo`. The excerpt is plain language, not an MCP response format. {{S.voice.partner.scope}} {{S.voice.partner.revoke}}

[Design research](../reports/How%20playful%20AI%20brands%20work.md) explains how the work of HeyClicky, OpenTag, Poke and Puff informed these choices.

## Editorial art

{{S.artwork.use}} Pair the supplied `basie-glass` button from `examples/headline.html` with `examples/dayglass.js`. Keep the 880px poster and canvas in the same square. The {{S.artwork.columns}} × {{S.artwork.rows}} sheet holds equally spaced angles in reading order, with the resting view at the centre. Map drags to those angles directly. The sheet loads on mouse hover or first use. A vertical swipe scrolls the page without fetching it.

Use the standalone turn WebP in a deck where you control playback, not as an autoplaying background. Shore images are full-bleed editorial backdrops; keep words on an opaque surface. The [letter cover](../examples/cover.html) and [glass cover](../examples/glass-cover.html) each export at 1200 × 630.

## Colour

{{md.colourTable}}

{{md.roleTable}}

{{S.colourRules.accentOnLight.instead}} {{S.colourRules.never.0}} {{S.colourRules.never.1}}

### Contrast

{{S.contrast.method}} These are kit pairs; actual product pages still require testing.

{{md.contrastTable}}

## Type, spacing and motion

{{S.type.headlineUse}} {{headline.name}} is provisional. {{S.type.switch}}

{{S.type.bodyNote}} {{S.type.browsers}}

{{md.typeTable}}

{{md.dimensionList}}.

## Components

{{md.classTable}}

## Copy

{{md.voiceRules}}

{{md.copyTable}}

## Product notes

{{product.name}} ({{product.repository}}), {{product.readAt}}. {{S.product.how}} {{S.product.icon}}

{{md.mappingTable}}

{{md.productSteps}}

{{S.product.tried}}

{{md.productLimits}}

The product's own rules win in the product:

{{md.productRules}}

## Not covered

{{md.notCovered}}

## File map

{{md.fileTable}}
