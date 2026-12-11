# Design

How the web page of Hale looks and why. Read this before adding a screen. The page is
`public/style.css` plus plain DOM built in `public/app.js` and `public/views.js`. There is no
build step and no dependency, and the content security policy allows no inline style.

The aim: calm, exact, minimal. A screen shows what a person needs to do the one thing the
screen is for. Everything else is cut, or opens on request.

## Tokens

All values live in the `:root` block at the top of `public/style.css`. Rules below that block
use tokens only: no raw colour, no pixel radius, no spacing outside the scale.

**Colour** is OKLCH, inside sRGB. Light and dark are equals and follow the system setting.
Each has a stronger variant under `prefers-contrast: more`. There is no switch of our own.

| Group | Tokens | Use |
| --- | --- | --- |
| Surfaces | `--color-bg-page`, `-sunken`, `-raised`, `-hover`, `-active`, `-scrim` | page, wells, buttons and dialogs, hover, pressed or selected, behind a dialog |
| Text | `--color-text-primary`, `-secondary`, `-disabled`, `-placeholder`, `-on-accent` | two tiers of text. There is no third, lighter tier |
| Edges | `--color-separator`, `--color-border-subtle`, `--color-border`, `-strong`, `--color-focus-ring` | a separator divides rows, a border encloses a field and reaches 3:1 |
| Accent | `--color-accent-subtle`, `-border`, `-solid`, `-solid-hover`, `-text` | means "this acts": the filled button, links, the switch, focus |
| Status | `--color-danger-*`, `--color-warn-*`, `--color-success-*` (`subtle`, `border`, `solid`, `text`) | only for their meaning |
| Chart | `--color-series-1` to `-6` | chart lines, each with its own dash pattern |

Contrast is measured, not guessed: every text pair is at least 4.5:1 and every field
border, mark and chart line at least 3:1, in all four appearances. Measure again after
changing a colour. The pairs to measure are every text token on every surface and tint it
can sit on, and the on-accent text on each solid.

**Type** is the system face in five sizes, in rem, so the reader's own text size applies.

| Token | Size | Line height | Use |
| --- | --- | --- | --- |
| `--text-title` | 1.5rem | 1.2 | page title, weight 600 |
| `--text-heading` | 1.125rem | 1.3 | section and dialog titles, weight 600; big numbers |
| `--text-body` | 1rem | 1.5 | long text: legal pages, leads, the focus list |
| `--text-ui` | 0.875rem | 1.5 | the default: rows, buttons, fields |
| `--text-caption` | 0.8125rem | 1.4 | second lines, labels above controls, hints |

Weights are 400, 500 and 600. Emphasis is one weight step, not a size. Numbers that change
or line up use `font-variant-numeric: tabular-nums`. Long text is capped at `--measure`.

**Space** is one scale: `--space-1` to `--space-8` (4, 8, 12, 16, 24, 32, 48, 64 px at the
default text size). Inside a group use 1 to 3. Between groups use at least twice the gap
inside them. Sections are `--space-6` apart or more.

**Radius**: `--radius-sm` 6, `-md` 8, `-lg` 12, `-xl` 16, `-full`. A box that holds another
with an even inset takes inner radius + inset + border, written as a `calc()`.

**Shadow**: `--shadow-border` (a ring, a lift, ambient depth), `--shadow-border-hover` and
`--shadow-overlay` for dialogs. Always with `border: 1px solid transparent`, so an edge is
still drawn in forced colours. In dark the shadow is one light ring.

**Motion**: `--duration-fast` 150ms for state changes, `--duration-enter` 350ms for a dialog,
`--ease-out`, and a press scale of 0.96. Movement and scale run only under
`prefers-reduced-motion: no-preference`. Fades stay.

## Components

Each is styled once. Use the class; do not restyle it in place.

- **Buttons** `.btn`: neutral by default. `.btn-primary` is filled with the accent,
  `.btn-quiet` has no surface, `.btn-quiet-danger` is quiet with danger text, `.btn-danger`
  is filled for the final step of removing something. Sizes: `.btn-small`, default,
  `.btn-large`. A disabled button is grey with readable text, never faded.
- **Fields**: `textField(label, input, error)` in `app.js` gives a visible label and ties the
  error to the field. A placeholder is never the label. `select` has the same shape.
- **Checkbox** `.check`: label and box are one target. **Switch** `input.switch`: for a
  setting that applies at once.
- **Links**: underlined, in the accent text colour. `.link` is a button that reads as a link.
- **Rows** `.list`: one hairline between rows, no box. Name in weight 500, second line in
  caption, the control at the end. `.facts` is a plain key and value list.
- **Sections**: `section` with an `h2.section-title`. A hint under it only when it says
  something the rows do not.
- **Copy field** `copyField(label, value)`: the value wraps so all of it can be read.
- **Dialog** `openDialog(title, body, { actions })`: actions sit in a row that stays in view
  while the text scrolls. The scroll does not pass to the page behind.
- **Notice** `.notice`: neutral. Add `.is-warn` for a warning. **Attention bar** `.alert`:
  one per page, at the top.
- **Marks** `.status-dot`, `.badge`: shape and colour say the same thing. Full dot is good,
  ring is attention, square is bad, thin ring is no data.
- **Empty state** `.empty`: what this place is, and one next step. `.empty-small` is one line.
- **Navigation**: five links. On a narrow page they get a row of their own.
- **Legal and plain server pages**: `main.doc`, same tokens, body size, capped line length.

Names of kinds of readings come from `METRIC_NAMES` in `app.js` and nowhere else.

## Rules: what we never do

1. No colour, radius or spacing value outside the token block.
2. No colour as the only cue. Pair it with text, a shape or an underline.
3. No status colour for anything but its status. No accent colour on things that do not act.
4. No more than one filled button in a view.
5. No hover style outside `@media (hover: hover)`. No `outline: none` on a control.
6. No target under 24 by 24 px, and 44 px on touch screens. No field text under 16px there.
7. No fixed height on a box that holds text. No sideways scrolling from 320px up.
8. No box or line where space carries the grouping. No scroll area inside the page for
   content that can simply be longer.
9. No text that repeats its heading, and no help text before it is needed. Things needed
   sometimes go behind a disclosure that names what it holds.
10. No raw field names or ids on screen.
11. No animation on things seen all day. No `transition: all`. No movement without the
    reduced-motion check.
12. No destructive action without a confirmation that says what is lost.
13. No `innerHTML`, no inline style, no font or script from elsewhere.

Never cut: consent and privacy text and its links, warnings that prevent losing data or a
key, and confirmation steps. Legal wording inside consent blocks stays word for word.

## Writing

Sentence case. Short labels. A button says what happens ("Sign in", "Remove my account and
data"). An error says what went wrong and what to do next, beside the field. Address the
reader as "you". No exclamation marks.

## Checks before a change ships

`npm test` with the browser tests. Look at the screen at 320, 390, 768 and 1280 px, in light
and dark, and with text at 200%. Tab through it: every stop shows a ring.

## What we follow from Apple's Human Interface Guidelines

Read for this page: Accessibility, Color and Dark Mode. The page stays a web page; it does
not imitate iOS controls.

- **Text size is the reader's.** Sizes are in rem and layouts hold at 200%.
- **Contrast.** 4.5:1 for text in both appearances, with a stronger set of colours when the
  system asks for increased contrast.
- **Colour.** One meaning per colour, never the only cue, and no token used outside its
  role. Colours are named by purpose, not by look.
- **Dark Mode.** Follows the system setting with no setting of our own. Dark values are
  chosen, not inverted. Raised surfaces are lighter than the page.
- **Controls.** 44 by 44 pt targets on touch, with about 12 pt between controls that have a
  surface and about 24 pt between those that do not.
- **Time.** Nothing a person needs disappears on a timer. Dialogs close by an action.
- **Motion.** Reduced motion replaces movement with fades.
- **Hard to undo.** Such actions ask for confirmation first.

Where the guidelines and the values in this file differ on a CSS detail, this file wins.
For flow and behaviour, the guidelines win.
