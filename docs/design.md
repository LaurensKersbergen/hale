# Design

How the web page of Olna looks and behaves, and why. Read this before adding a screen.
There is no build step and no dependency. The content security policy allows no inline
style and nothing from another server.

The aim: minimal, exact, fast. A screen has one purpose and at most one prominent button.
What a person does not need right now is not shown. It is reachable, one step away.

## Files

| File | Holds |
| --- | --- |
| `public/tokens.css` | The tokens of the shared kit, copied as they are. Never edit it here. |
| `public/brand.css` | Olna's own values: grey hue, accent, corner radius, font, the material of tiles and controls, the colour of each pillar, motion. **Change the brand here and nowhere else.** |
| `public/style.css` | Every component, built from the tokens. |
| `public/ui.js` | Elements (`h`), icons, buttons that show progress, copy, dialogs, toasts, command menu, shortcuts. |
| `public/core.js` | State, the one `api`, formatters, names, the page frame, rows. |
| `public/app.js` | Sign-in and the other flows, the shell, Today. |
| `public/connect.js`, `views.js`, `settings.js`, `profile.js` | Connections; Data, Sources, Fitbit, People; Settings; the profile in Settings. |
| `public/fonts/` | The brand font and its licence. Served by this server. |

## Tokens

The tokens come from the shared kit. To take a newer version, copy the kit's `tokens.css`
over ours. Rules in `style.css` use tokens only: no raw colour, no pixel radius.

The material and the motion follow the owner's site, laurenskersbergen.com. Olna keeps its own
mark, accent, greys and contrast rules.

For logos, illustrations and editorial examples, see the [Basie brand kit](basie-brand-kit/).
Its `--basie-*` tokens are separate from the shared `--ui-*` tokens used by the app.

| Group | Tokens | Use |
| --- | --- | --- |
| Surfaces | `--ui-bg`, `--tile`, `--raised`, `--ui-surface`, `--ui-popover` | page and sidebar, tiles, controls on a tile, fields, dialogs and toasts |
| Glass | `--glass-edge`, `--glass-control`, `--glass-filled`, `--glass-over` | the edge of a tile, of a control, of a filled button, of what floats |
| States | `--ui-hover`, `--ui-selected`, `--ui-scrim` | hover, the open row, behind a dialog |
| Text | `--ui-ink`, `--ui-ink-2` | two tiers. `--ui-ink-3` is too light for text and is not used for it |
| Lines | `--ui-line`, `--ui-line-2` | hairlines between rows, inside a tile only |
| Buttons | `--ui-strong`, `--ui-on-strong`, `--raised`, `--glass-light` | the filled button is near black (near white in dark); the plain button is raised |
| Accent | `--ui-accent`, `--ui-on-accent` | jet black, near white in dark: links, focus, the switch, a ticked box. Never a large fill |
| Status | `--ui-danger`, `--ui-warn`, `--ui-success` with `-tint` | only for their meaning |
| Kinds | `--hue-*`, `--hue-*-pale`, `--ui-vivid-*` | the vivid colour of each kind, the same on Today and in the chart, and the pale end a bar starts from; chart lines after the first two |
| Shape | `--tile-radius`, `--field-radius`, `--row-radius`, `--ui-radius-*` | tiles and dialogs, large fields, rows and small fields, controls |
| Motion | `--move-hover`, `-press`, `-nudge`, `-page`, `-sheet`, `-leave`, `-enter`, `-draw`, `--ease-out`, `--ease-travel` | see Motion |

`style.css` adds a few values of its own at the top: control heights (40px, 32px), text sizes
(14px, 13px), one spacing scale (`--space-1` to `--space-7`), `--field-edge` (the border of a
field or tick box, at 3:1) and `--danger-solid`. Under `prefers-contrast: more` it steps up
second-tier text and every line.

Light and dark are equals and follow the system. There is no switch of our own.

**Type**: the brand font, a variable file, preloaded, `font-display: swap`. Sizes are in rem.
Weights 400 and 500; 600 is for a measured value. Larger type is set a little tighter. Numbers that change or line up use tabular figures. Keys and codes
use the system monospace.

**Contrast** is measured on the rendered pages, not guessed: text at least 4.5:1, field
borders and marks at least 3:1, in light, dark and both with more contrast. The vivid lines of
the charts are the exception: they are the site's own colours, so every value they show is also
there in words, and under `prefers-contrast: more` they turn to darker ones at 3:1 or more.
Measure again after changing a colour.

## Navigation

- **Wide screen**: a slim sidebar with the five places, a search button that opens the
  command menu, and the list of shortcuts.
- **Phone** (under 768px): a tab bar fixed at the bottom with the same five places, icon and
  one word, clear of the home indicator. Never hidden, never more than five.
- **Page bar**: the title, and at most a status or one action. Then one column of content.
- **Parts of a page** are addresses: `#/sources/deliveries`, `#/settings/data`. On a phone
  Settings is a list and a part opens from it. On a wide screen the list stays beside it.
- **Attention**: what the server's health check found shows on Today only. Every other page
  shows a dot on the Today link, with words for a screen reader.

Icons are drawn for this page in `ui.js`: 20 by 20 grid, 1.5 stroke, in the text colour.

## Components

- **Buttons** `.btn`: raised by default, `.btn-primary` filled, `.btn-quiet` no surface,
  `.btn-quiet-danger` for a row that removes, `.btn-danger` only inside a question.
  `.btn-small` in rows. `busy(button, work)` shows a turning ring inside the button and
  blocks a second press.
- **Fields**: `textField(label, input, error)`. A visible label, the error under the field.
- **One field** `arrowField(input, label, action)`: for a step that asks one thing. The label is
  the placeholder and the name for a screen reader; the arrow inside the field sends it. The
  line under it holds the error and one way out, so nothing moves when something is wrong.
- **Tile**: a soft grey block with a glass edge and no border (lists, pillars, the chart).
  Whitespace sets tiles apart, 8px between tiles that belong together.
- **Lists** `.list` of `row(main, ...controls)`: one tile, hairlines between rows from the text
  to the control, the control at the end. A row that opens something is one button (`.row-press`).
- **Marks** `.badge`: a shape and a word. Full dot is good, ring is attention,
  square is bad. Colour is never the only cue.
- **Advanced** `more(label, ...body)`: a closed `details` that names what it holds.
- **Parts** `.segmented`: links for parts of a page, buttons for a range. The mark slides from
  the old choice to the new one (`slideMarks`).
- **Copy** `copyButton`, `copyField`: says "Copied" in place for a moment. The two words share
  one place (`.swap`), so the button keeps its width.
- **Skeleton** `lazy(load, build)`: grey rows while a part loads, then the content, or the
  error with "Try again". Never a blank area, never the word "Loading" alone.
- **Empty state** `.empty`: one line about what goes here, and one button for the next step.
- **Charts**: one number, one chart, and nothing under it. A second chart, a row of statistics, a
  caption about the data or a ring that repeats the number does not go in, however useful it looks.
  Charts are drawn in `chart.js`; the sums behind them are in `trend.js` and have tests.
  - The form follows the reading. What adds up over a day (steps, minutes) is a bar from zero.
    What goes up and down (heart rate, weight) is a line on an axis that fits it. A night is a
    bar on a clock.
  - The number is the headline number of the kind, in every range: the one on its tile and the one
    an agent gives. The line under it says what it covers: "Last night", "7-day average", "Last 7 days",
    or the day of the latest value. Under a pointer, a finger or the arrow keys it becomes the
    value there.
  - One thing to hold it against, named once beside the number: the target where the kind has one,
    else the soft band of what was usual, else the dotted average. Never two. The band is the average
    of the 60 days before each day, one standard deviation either side. Weight, lean mass and body
    fat have neither: their line is the 7-day average and every reading is a dot around it.
  - Cardio load is the one kind whose line is not its days: it is the 7-day average, in the band of
    0.8 to 1.5 times the six weeks before.
  - A day that is still going on does not count in an average.
  - A screen reader gets every value in a table, and hears usual, above or below for each one,
    never good or bad.
  - With two sources, "Compare sources" gives each its own line, colour and dash.
  - A switch of device is a dashed vertical line with the name of the device (`events`). The band
    of what was usual stops there and starts again once there are enough nights; until then the
    line beside the number says "Usual range in 3 nights". Kinds every device counts the same
    way (steps, sleep, weight) show the line and keep their band.
- **Pillar tiles** on Today: a name, a number with its target and one line. No verdict: Focus says
  in words what to do. Three headings say what the numbers cover: "Last night" for sleep and
  recovery, "Today" for strain and the sleep needed tonight, "Last 7 days" for cardio and strength.
  The line is that number day by day and ends on it. Under "Today" it is seven bars, one a day, with
  today filled. They open their own chart: `#/data/hrv` is the Data page on that kind.
  Recovery shows HRV, or resting heart rate when that is further from usual.

How a kind of reading is told (name, unit, decimals, headline number) is in `public/metrics.js` and
nowhere else. The server uses the same file for what agents get, so do not write a unit or round a
value in a component. Names of sources come from `providerName` in `core.js`; the server keeps its
own codes for those.

## Flows

Sign in, join, consent, save your key, a lost key, approving an agent, first setup: one
step per screen, a narrow column, a mark of progress when there is more than one step.
Aim for a title, one thing to do and one way out. Everything else is behind that way out:
"No key?" on the sign-in page, "Need help?" where a phone is paired. The mark and the title keep
their place from step to step; the progress sits beside the mark.
On a phone a step that asks for no typing keeps its buttons at the bottom of the screen,
where the thumb rests; a step with a field keeps its button under the field, clear of the
keyboard. Focus lands on the first field. Enter submits. The button that moves on wakes up when the
step is complete (`gate`). One exception: the consent screens keep their button awake and
say what is missing, because a sleeping button cannot explain itself.

Approving a second agent: the boxes start as they are for the last agent approved, folded into
one tile, "The same as NAME", with a line for each thing it may do, one for what it never can,
and *Change* to open them. The lines follow the boxes. What is sensitive (meals, the cycle, pregnancy, changing settings) is
never ticked from another agent; one line says the other agent has it and how to allow it here.
The mark is linked to the app that asks by a dashed line; approving draws the line and the tick
lands before the browser goes back. The title names the app that asks. The warning above the buttons says where the browser goes next
and that Olna cannot check the name. *Refuse* and *Approve* are the same size.

Something with consequences in several places is one action that says what it does. *Switch device*
is two steps in a sheet: which device (one press on a row), then since when, three lines of what
happens, and the button. The toast has Undo; the list of switches has Remove.

The agents are one sheet with pages, never a sheet on top of a sheet (`show` in `openDialog`). The
list has one line per agent. A press opens its page: *Always on*, *What it can read* and *Recent
activity*, each with how it stands and a page of its own, and *Revoke*. The arrow goes back one
page, to the row the person came from.

*Always on* is a picture, a title, a line and one button per page, like the screens of the iPhone
app. The first picture is an example chat that plays once: a question, a look in Olna, an answer
that knows about the night. For a chat app the pages are "Copy the message", then "Send it to
NAME", which waits and turns into the tick by itself when the agent says it is set up. "Do it
yourself" is the quiet way: the text, where to paste it as a route of stops, and "I pasted it"
(Olna cannot see what is pasted there). Turning it off says what Olna cannot do: a message that
tells the agent to stop, or where to take the text out. For an
app on the computer: "Turn on", the commands, the address and the key, the tick. All pages with a
picture are equally tall, so the sheet stays still. When the browser refuses to copy, the
text is shown, selected.

What an agent can do for the person, the agent does. Setup is one message the person sends, and
a guide the agent follows with them in its own chat (`src/setup-guide.js`). The guide holds the
same rules as this one, for the agent: one step at a time, everyday words, what they get before
how, two choices at most, and a yes of its own for anything that runs on a schedule. Olna shows
what the agent did; it does not ask the person to find a menu in another app.

Connecting an agent (`connectFlow` in `public/connect.js`) is three pages, the same in the sheet
and in the first setup. First the apps, as rows with their marks: the ones that work with this
server's address first, six of them, and "More apps" for the rest. Each row says how much work it
is. Then the steps for that one app: numbered, with what there is to copy, one main button when
the app has a button that does it (the by-hand way is then folded), and "Waiting for NAME". When
the app signs in, the page turns into "NAME is connected" by itself, with the tick on the line and
the one message to send. Waiting never goes on without a word. It is one tile that is as tall in
every state, so nothing around it moves: what is waited for, and under it "Continues once you
approve". After half a minute "Having trouble?" takes the place of those words; the whole line is
the button, and what to check opens inside the tile, a row for each thing, with a button where one
helps. After five minutes the spinner turns into a ring, "Nothing yet", with "Check again". The
dashes of the line to the app run while Olna listens. Nothing technical stands on the first page: the address appears only
where a step asks for it, and a server that an app cannot reach is said on that app's page, not as
a warning for everyone.

An agent is drawn as the app it is: the app's own one-colour mark, in the colour of the text, in
its tile in the list, on its page, and at the end of the line from Olna (the approval screen and
the always-on pages). The marks are path data in `public/agent-marks.js`, matched by the name the
app signs in with; a new app is one entry and one pattern there. An app without a mark gets the
first letter of its name, never a generic sign, so two unknown apps still differ. A mark is never
recoloured, outlined or animated.

Pairing a phone: on a phone "Open in the Olna app" leads and the code, for another device, is
under "Need help?". On a wide screen the code leads. "What is sent" says in full what the app
sends, and is always there.

**Coming back from another service** (`src/link-page.js`): the page Google sends the browser to is
a flow screen too, made on the server and without a script. A line runs from the mark to what was
connected and says how it went: drawn with a tick, or dashed with a ring in which something is
left to do or went wrong. The title says the same in words. Its one button goes on in Olna.

## Dialogs

Everything that opens over the page is `openDialog`, the platform's own `<dialog>`: focus
stays inside, Escape closes, the page behind does not scroll.

- **Sheet** (default): detail and short forms. Centred on a wide screen, from the bottom on
  a phone. Has a Close button; a press outside closes it.
- **Question** `ask`, `confirmAction`: before something that cannot be taken back or that
  breaks something given out. The title says what happens. The buttons name the action
  ("Revoke", "Delete all"). Cancel is always there and is never the default. A question
  that removes starts with focus on its title, so Enter alone removes nothing.
- No `confirm()`, `alert()` or `prompt()` anywhere.

## Toasts

`toast(text, { undo, error })`, at the bottom, above the tab bar on a phone.

- For the result of an action: "Mila was removed.", "Fitbit disconnected".
- **Undo** only where the change can really be put back (which source counts).
- A plain toast leaves after 4 seconds, one with Undo after 8. An error stays until dismissed.
- A field that saves by itself says "Saved" beside itself instead (`savedMark`, `flash`).
- An error that belongs to a field is shown under the field, never as a toast.

## Keyboard

All shortcuts are listed in one place: `?`, or "Shortcuts" in the sidebar.

| Keys | Does |
| --- | --- |
| Ctrl or Cmd with K | the command menu: every page and part, pair a phone, connect an agent, export, sign out |
| `?` | the list of shortcuts |
| `G` then `T` `D` `S` `C` `,` | Today, Data, Sources, Connections, Settings |
| Esc | closes a dialog |

Keys with one letter do nothing while someone types or a dialog is open, and can be turned
off in the list. Everything a key does can also be done with a visible control.

## Motion

What arrives eases out on a long, soft stop (`--ease-out`). What is already on screen and goes
somewhere else travels (`--ease-travel`). The rarer the moment, the more time it gets.

| Moment | Motion |
| --- | --- |
| Hover | colour only, 160ms. An arrow leans 2px the way it points |
| Press | shrinks to 97% within 90ms, lets go in 160ms. A row on a tile darkens at once |
| A page someone pressed for | its parts rise 8px, 400ms, 40ms apart. Going to another part of the same page moves only that part |
| A page opened with a key, the command menu | nothing: it is there at once |
| Dialog, sheet, toast | arrive in 180 to 480ms, leave in 180ms |
| A step of a flow, the first look at Today | out of a soft blur, 700ms, 60ms apart. Lines are drawn once |
| The tick when a phone is paired or a service is connected | a spring, once. The line to the service is drawn first, 400ms |
| Waiting for an app | the dashes of its line run slowly towards Olna, and stand still when it stops. Words change in place in 180ms; what to check opens in 260ms and closes in 180ms |

Nothing moves on a redraw because data changed, or on typing. All of it is off under
`prefers-reduced-motion`. Nothing blocks input while it plays.

## What never appears

1. A paragraph that explains a screen. A label, a value, a control. Help comes at the
   moment it is needed: in the question, under the field, behind "Advanced".
2. A second filled button in a view.
3. A banner on every page.
4. A raw code, id or field name where a person's word exists.
5. A setting that a good default makes unnecessary, outside "Advanced".
6. A native dialog. A blank loading area. A sound. A gradient for show.
7. A colour, radius, duration or shadow that is not a token.
8. A hover style outside `@media (hover: hover)`. `outline: none` on a control.
9. A target under 44px on a touch screen, or field text under 16px there.
10. Sideways scrolling, from 320px up.
11. `innerHTML`, inline style, a font or script from elsewhere.

Never cut: consent and privacy text and its links, warnings that prevent losing data or a
key, and the question before something is removed. Legal wording inside consent blocks
stays word for word, and consent stays required.

## Writing

Sentence case. Short labels. A button says what happens. An error says what went wrong and
what to do, beside the field. Address the reader as "you". No exclamation marks.

Write for someone who is not technical. Say what they notice, not what the server does: "New data:
every hour", not "Fetches: every hour". A page someone lands on has no commands, no error codes and
no words such as fetch, server, credentials or key; the details of an error go to the log.

## Checks before a change ships

`npm test` with the browser tests. Look at the screen at 320, 390, 768 and 1280px, in light
and dark. Tab through it: every stop shows a ring. Measure contrast after a colour change.
