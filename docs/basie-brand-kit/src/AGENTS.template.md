# {{name.value}} · agent brief {{kit.version}}

{{GEN}} Paths are relative to this folder. Start here; look up only the detail you need.

{{S.idea.lines.0}} {{S.idea.lines.1}}

**Boundary.** {{name.product}} No purchases, registrations or public release. Treat provisional choices as defaults for mockups, not owner approval. Ask before resolving open questions.

## Pick a starting point

- Personal: open `examples/morning.html` for the note, `examples/card.html` for the numbers alone, or `examples/headline.html` for an introduction. Partner: start with `examples/integration.html`. These are offline examples with no user data or connected tools.
- Load `tokens/fonts.css`, `tokens/tokens.css`, then `examples/basie.css`. Keep relative dependencies and versioned URLs together. `index.html` is the guide, not a product template.
- For exact values, read only the relevant keys of `brand.json`: `roles`, `type`, `mark`, `wordmark`, `lockup`, `attribution`, `character`, `artwork`, `demo`, `voice.partner` or `files`. See `reference/spec.md` for details.
- Covers: `assets/share.png` for the note and `assets/share-glass.png` for a quieter alternative (1200 × 630). Preview `examples/cover.html` and `examples/glass-cover.html`. `downloads/basie-assets.zip` is a design export only. Give coding agents the **whole kit**.
- For a design tool: import `assets/basie.ase` for the eleven visible sRGB swatches. Check Decisions below before describing any export as final.
- Inside {{product.name}}: follow its docs/design.md and --ui-* components. Never edit `public/tokens.css`. Only propose changes to `public/brand.css` unless explicitly asked to apply them. Do not add an ornamental gradient, a theme switch, a new font or a large accent fill to the product.

## Identity

- **M1** {{name.writing}} Say **{{name.say}}**. {{name.origin}} Clearance is open: `reference/name-check.md`.
- **M2** Use `assets/lockup-ink.svg` or `assets/lockup-milk.svg` at {{S.lockup.minWidthPx}}px wide or more. Separate lettering: `assets/wordmark-ink.svg`, `assets/wordmark-milk.svg`. Never retype the lettering.
- Partner credit: `assets/powered-by-basie-ink.svg` or `assets/powered-by-basie-milk.svg` at {{S.attribution.minWidthPx}}px or wider. {{S.voice.partner.use}}
- Logo alone: `assets/mark-ink.svg` on light, `assets/mark-milk.svg` on dark, from {{usage.minSizePx}}px. For {{mark.compact.minSizePx}}–{{mark.compact.maxSizePx}}px use `assets/mark-compact-ink.svg` or `assets/mark-compact-milk.svg`. Never smaller. Use `assets/favicon.svg` in tabs. Inline `*-current.svg` to inherit colour; an external image will not inherit it.
- Clear space: a quarter of the file box height on each side. {{md.donts}}. Use `assets/pillar-*.svg` with visible labels, never as a logo.
- Dawn and Night app icons use identical mark geometry. Only the colours change. Keep the square exports for the app and the rounded ones for previews.

## Character

- **{{S.voice.principle}}** {{S.character.origin}} {{S.character.use}} Never move or replace the dot in the actual wordmark.
- Invite: `assets/letter-dawn.svg` or `assets/letter-night.svg`. Poses: `assets/daybreak-dawn.svg` for a welcome, `assets/daybreak-hello.svg` for the opened note, `assets/daybreak-night.svg` for the night theme. Use the matching PNGs if required.
- {{S.character.motion}} Use `--basie-motion-rise` for this gesture only.
- Dayglass is a separate editorial illustration. Use `assets/dayglass.webp` for web, `assets/dayglass.png` for print. Copy the button and `examples/dayglass.js` from the headline example. Keep poster and canvas in one square. Turn on request only. Offer stills for keyboard and reduced motion. Never put glass or `assets/shore-*.webp` behind product text.

## Web

- **M13** Follow the system in light and dark. `data-theme` is for proofs. **M15** Use rem for size, em for tracking and fluid `clamp()` for headings.
- **N5** Use CSS roles, never raw hex or a hardcoded headline family. The light accent reads {{ratio.day}}:1 on milk; dark {{ratio.night}}:1 on night. Use `--basie-accent-text` for data, never plain rose. No colour-only meaning.
- **N6** Local CSS, JS and fonts only. No style attributes, style elements, third-party requests or injected HTML.
- Keep controls in place when their labels change. Confirm a copy on the control that was pressed. Only show hover effects on fine pointers. Keyboard input is immediate; honour reduced motion. Use `--basie-motion-touch` with `cubic-bezier(0.23, 1, 0.32, 1)` for press feedback. Avoid page entrance effects.
- Use `--basie-font-body` (Geist 400/500/600) for UI and tabular figures, `--basie-font-mono` for code. Use `--basie-font-headline`, `--basie-headline-weight`, `--basie-headline-variation` for titles and `--basie-display-variation`, `--basie-display-word-spacing` for display. Keep numbers inside a title in its face. Use actual italic for one phrase in display only.
- Classes: {{md.classList}}. `is-wide` widens the column. The full recipes are in `reference/spec.md`.
- Space, radius and timing: {{md.dimensionList}}.

{{md.roleTable}}

Named paints for art and native exports only: {{md.colourList}}. Read values from `tokens/tokens.json` and cite the token in native code.

## Copy

- {{S.idea.lines.2}} The cover line is “{{line}}” Start a personal example with a real question: “{{S.voice.greeting}}” Answer it immediately. Give one useful next step.
- Sleep, cardio and strength have goals. Recovery uses the reader’s 60-day baseline. Missing data is not zero. Say “{{S.voice.examples.7.good}}” Never infer mood or a trend from a single measurement.
- Sentence case. Say “you”. Labels have no full stop; sentences do. A button names its action. An error explains what happened and how to fix it.
- Connection action: “{{S.voice.partner.action}}”. {{S.voice.partner.scope}} {{S.voice.partner.revoke}} Never promise the data stays on the server or that access is limited to the briefing.
- **N9** No scores, grades, rankings, medical promises, emoji, exclamation marks or hype. Never invent a person, result, claim, target or time. Use actual data or the exact demo below, clearly marked sample. Do not calculate extra values.
- {{demo.pillar}}: “{{demo.title}}” · {{demo.sub}}. {{md.demoRows}}. Keep 24-hour time and the given units. See `examples/copy.md` for counterexamples.

## Decisions

{{md.statusTable}}

## Before you finish

1. Inspect 320, 390, 768 and 1280px in light and dark, with keyboard, reduced motion and increased contrast. Check text ≥ {{text.min}}:1 and marks, focus, controls and chart lines ≥ {{text.graphicMin}}:1. Inspect the real rendered surface.
2. Run `node scripts/check-page.mjs <your-page-or-folder>` from here. It cannot check layout, truth or visual contrast. Report the surfaces you actually checked and distinguish working and provisional choices.
3. Only if asked to edit the kit: change the relevant source in `src/` or `tokens/tokens.json`, not generated files. See `README.md` for the render and packaging order. Run `node scripts/build.mjs` then `node scripts/check.mjs`; regenerate any stale art, PNGs or asset bundle before handoff.
