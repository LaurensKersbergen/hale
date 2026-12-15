# {{name.value}} · production reference

{{kit.version}} · {{kit.dateWords}}. {{GEN}}
Start with AGENTS.md. Paths below are relative to the kit root.

## The promise

**{{S.idea.lines.0}}** {{S.idea.lines.1}}

The [product vision]({{S.positioning.source}}) is the source of direction. [Hale’s README]({{product.repository}}#readme) describes the product. {{S.positioning.today}} {{S.positioning.direction}}

{{md.audiences}}

{{md.principles}}

{{S.positioning.avoid}}

## Identity

{{name.origin}} Pronounced **{{name.say}}**. {{name.writing}} {{name.product}} See [name and clearance notes](name-check.md) before commissioning public work.

{{S.mark.description}} {{S.mark.usage.minSizeText}} {{S.mark.usage.clearSpaceText}}

Regular and compact share a {{mark.grid}}-unit grid and a half-width of {{mark.outerRadius}}. {{S.mark.construction}} The compact cut only opens the counter. Use `brand.json` → `mark.path` or `mark.compact.path` with `fill-rule="evenodd"`. {{md.donts}}.

{{S.wordmark.note}} {{S.lockup.note}}

{{S.appIcon.note}} {{S.favicon.note}}

## Throughline

{{S.character.origin}} {{S.character.use}} {{S.artwork.use}}

- **Film:** lens → watch → phone → app → line alone → lens. {{S.character.motion}} Duration {{art.durationMs}} ms at {{art.fps}} fps. The beat with no glass matters: the person can leave Basie too.
- **Framing:** use a 16:9 master at its natural ratio. If cropping for phones keep the middle square intact, including the entire app window and the wordmark. No parallax, pulsing or device-dependent colour changes.
- **Accessible playback:** copy the figure in [the introduction](../examples/headline.html) with `examples/throughline.js` and `examples/basie.css`. Use the still poster until the viewer presses play. The silent film has no spoken information. Text alternative: “{{S.character.alt}}”
- **Stills:** `brand.json` → `character.states` lists times and files for both palettes. For decks, the [Dawn](../examples/cover.html) and [Night](../examples/glass-cover.html) covers export at 1200 × 630. Use the transparent PNG for artwork without the wordmark. Never stretch or recolour a render.

[Design research](../reports/How%20playful%20AI%20brands%20work.md) describes the references and what makes the character Basie’s.

## A result you can take with you

{{demo.note}} {{demo.comparison}} In the [personal example](../examples/morning.html): “{{answer}}” {{demo.coverage}}. [Recompute it](../examples/builder.html) with `node examples/review.mjs` and `examples/record.json`. It must give the same result without a server, assistant or Basie installation.

For partners, use `assets/powered-by-basie-ink.svg` or `assets/powered-by-basie-milk.svg` from {{S.attribution.minWidthPx}}px. {{S.voice.partner.use}} The [team example](../examples/integration.html) is a proposed summary-only request, not an available permission. {{S.voice.partner.scope}} {{S.voice.partner.revoke}}

For a future prototype: “{{demo.runner}}” {{demo.rule}}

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
