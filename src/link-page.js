// The page a person sees when another service sends their browser back to Hale: connected, not
// connected, or one step to go. It is a flow screen of the web page (public/style.css, "a
// connection") made on the server. The content security policy allows no inline style, and the
// page needs no script.
import { escape } from './markdown.js';

// The icons of public/ui.js, on the same 20 by 20 grid.
const ICONS = {
  pulse: 'M2.5 10.5H6l2-5.5 3.5 10 2-4.5h4',
  check: 'M4.5 10.5l3.5 3.5 7.5-8',
  close: 'M5.5 5.5l9 9M14.5 5.5l-9 9',
  // An exclamation mark: something is left to do.
  todo: 'M10 5v6M10 14.5h.01',
};
const icon = (name, size) => `<svg class="icon" viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;

const MARKS = { ok: 'check', todo: 'todo', bad: 'close' };

// Everything here is plain text and is escaped; nothing is taken as HTML.
//   state    'ok', 'todo' (something is left to do), 'bad', or 'wait' (goes on by itself)
//   lead     one or two sentences under the title
//   facts    [[label, value], ...]
//   action   { href, label }: the one button
//   note     a line under the button
//   next     where the browser goes by itself, at once
export function linkPage({ title, state, lead, facts = [], action, note, next }) {
  const mark = MARKS[state] ? `<span class="link-mark">${icon(MARKS[state], 16)}</span>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fdfdfd" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0a0a0b" media="(prefers-color-scheme: dark)">
${next ? `<meta http-equiv="refresh" content="0;url=${escape(next)}">\n` : ''}<title>${escape(title)} · Olna</title>
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/brand.css">
<link rel="stylesheet" href="/tokens.css">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main class="flow link-page is-${state}">
<div class="flow-top" aria-hidden="true"><div class="link-line"><img class="flow-mark" src="/icon.svg" alt="" width="40" height="40"><span class="link-wire">${mark}</span><span class="link-end">${icon('pulse', 22)}</span></div></div>
<h1>${escape(title)}</h1>
<p class="flow-lead">${escape(lead)}</p>
${facts.length ? `<dl class="facts link-facts">${facts.map(([label, value]) => `<dt>${escape(label)}</dt><dd>${escape(value)}</dd>`).join('')}</dl>\n` : ''}${action ? `<a class="btn btn-primary btn-block" href="${escape(action.href)}">${escape(action.label)}</a>\n` : ''}${note ? `<p class="caption">${escape(note)}</p>\n` : ''}</main>
</body>
</html>
`;
}
