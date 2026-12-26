import { api, state, refresh, plural, ago, dateText, page, pageHead, row, rowName, rowSub, savedMark, flash, more, lazy, bytes } from './core.js';
import { h, icon, busy, copyButton, copyField, openDialog, confirmAction, spinner, toast } from './ui.js';
import { APPS, connectGuide, reachable } from './agents.js';
import { MARKS, letterOf, markOf } from './agent-marks.js';
import { alwaysOnFor } from './always-on.js';
import { SETUP_MESSAGE, STOP_MESSAGE, TEST_PROMPT, UPDATE_MESSAGE, standingInstructions } from './setup.js';
import { qrMatrix, qrPath } from './qr.js';
import { fitbitRow } from './views.js';

// Everything about what is connected to this server: the phone that sends, the agents that
// read, Fitbit, and for the rare case the keys and links made by hand.

// ---------------------------------------------------------- pairing panel

const ONLY_HERE = 'This address only works on this computer. Open Olna through an address your iPhone can reach, then pair again.';

// What the app sends, said in full where someone looks for it.
const APP_SENDS = 'The Olna app sends Apple Health data to this server: every kind of measurement you allow on the Health permission screen, with sleep, workouts, meals, the cycle log and pregnancy when you allow those, and the name of the device that measured it. What you do not allow there stays on your phone.';

// The code and whether it worked. What helps when it does not is one step away. On a phone the
// app is one tap away, so that button leads and the code is for a second device.
export function pairPanel({ onPaired } = {}) {
  const known = new Set(state.status.tokens.map((t) => t.id));
  const qrBox = h('div', { cls: 'qr' });
  const serverLine = h('code', {});
  const codeLine = h('code', { cls: 'pair-code' });
  const statusLine = h('div', { cls: 'live', 'aria-live': 'polite' });
  const reachLine = h('p', { cls: 'notice is-warn', hidden: true }, ONLY_HERE);
  const network = [h('dt', { hidden: true }, 'Network'), h('dd', { hidden: true }, 'The same Wi-Fi as this server')];
  const openLink = h('a', { cls: 'btn btn-primary btn-block' }, 'Open in the Olna app');
  let paired = null;
  let timers = [];

  const setStatus = (kind, text) => statusLine.replaceChildren(kind === 'waiting' ? spinner() : h('span', { cls: `pulse ${kind}`, 'aria-hidden': 'true' }), text);

  async function newCode() {
    try {
      const p = await api('/api/pairing', { method: 'POST', body: {} });
      const matrix = qrMatrix(p.link);
      if (matrix) {
        const { d, size } = qrPath(matrix);
        qrBox.replaceChildren(h('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Pairing code for the Olna iPhone app' }, h('path', { d })));
      } else {
        qrBox.replaceChildren(h('p', { cls: 'caption' }, 'This server address is too long for a QR code. In the app, choose “Enter the code by hand” and type the server and code from “Need help?”.'));
      }
      serverLine.textContent = p.server.replace(/^https?:\/\//, '');
      codeLine.textContent = `${p.code.slice(0, 4)}-${p.code.slice(4)}`;
      openLink.href = p.link;
      reachLine.hidden = p.reach !== 'this-device';
      for (const el of network) el.hidden = p.reach !== 'network';
      if (!paired) setStatus('waiting', 'Waiting for your iPhone…');
      timers.push(setTimeout(() => !paired && newCode(), (p.expires_in - 15) * 1000));
    } catch (err) {
      setStatus('bad', err.message);
    }
  }

  async function poll() {
    try {
      const status = await api('/api/status');
      const device = status.tokens.find((t) => t.scope === 'write' && !known.has(t.id));
      if (!device) return;
      if (!paired) {
        paired = device;
        stage.classList.add('is-done');
      }
      const days = status.coverage.reduce((n, c) => Math.max(n, c.days), 0);
      if (days > 0) setStatus('ok', `${device.name} is connected. ${plural(days, 'day')} of history received.`);
      else setStatus('ok', `${device.name} is connected. Waiting for data…`);
      onPaired?.(status);
    } catch {}
  }

  const stage = h('div', { cls: 'pair-stage' }, qrBox, h('span', { cls: 'pair-done', 'aria-hidden': 'true' }, icon('check', 28)));
  newCode();
  timers.push(setInterval(poll, 2000));

  const appUrl = state.status.ios_app_url;
  const facts = h('dl', { cls: 'facts' },
    !appUrl && [h('dt', {}, 'App'), h('dd', {}, 'Build it once from the ios folder; the README shows how')],
    network,
    h('dt', {}, 'Server'), h('dd', {}, serverLine),
    h('dt', {}, 'Code'), h('dd', {}, codeLine),
  );
  const onPhone = matchMedia('(pointer: coarse) and (max-width: 47.99rem)').matches;
  const el = h('div', { cls: 'pair' },
    onPhone ? openLink : stage,
    h('div', { cls: 'pair-state' }, statusLine, appUrl && h('a', { cls: 'caption', href: appUrl, target: '_blank', rel: 'noopener' }, 'Get the app')),
    reachLine,
    h('div', { cls: 'pair-more' },
      more('Need help?', onPhone && stage, facts),
      more('What is sent', h('p', { cls: 'hint lead' }, APP_SENDS)),
    ),
  );
  return {
    el,
    stop: () => {
      timers.forEach((t) => {
        clearTimeout(t);
        clearInterval(t);
      });
      timers = [];
    },
  };
}

// ------------------------------------------------------------ agent panel

const MAKE_REACHABLE = 'https://github.com/LaurensKersbergen/hale#make-it-reachable';
const outLink = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

// A value to copy that keeps its lines: a config block or two commands.
const copyBlock = (label, value) => (value.includes('\n')
  ? h('div', { cls: 'field' }, h('div', { cls: 'field-label' }, label), h('div', { cls: 'field-box' }, h('code', { cls: 'agent-text', tabindex: '0' }, value), copyButton(value)))
  : copyField(label, value));

// How much work an app is, said before it is chosen.
const EFFORT = { 'one-click': 'One click', command: 'One command', settings: 'In its settings', code: 'In your own code' };
// How many apps stand in the list before "More apps".
const APPS_FIRST = 6;
// How long the page waits for an app before it offers help, and before it stops asking the
// server and says so. Signing in and approving takes well under a minute when nothing is wrong.
const HELP_AFTER_MS = 30_000;
const STOP_AFTER_MS = 5 * 60_000;

// Connecting an agent, one thing on each page: which app, the steps for that app, and the one
// message to send it once it is in. The page with the steps waits: when the app signs in and is
// approved (on its own screen, often in another tab), it turns into the last page by itself.
//   show(title, lead, body, { picture, actions, back, from, focus })
//           draws a page: in a sheet (openConnectAgent) or as a step of the first setup
//   onKey   opens the agent keys, where there is a place for them
//   done    what the last button does
//   first   what stands under the list of apps, such as "Not now"
// Returns { stop }: ends the waiting.
export function connectFlow({ show, onKey, done, first = [] }) {
  const { base_url: b, reach } = state.status;
  let watch = null;
  let wait = null;
  const stop = () => {
    clearInterval(watch);
    window.removeEventListener('focus', wait);
    watch = null;
  };
  // Every page ends the waiting of the one before it, before it starts its own.
  const page = show;
  const tile = (name) => h('span', { cls: 'row-icon' }, agentMark(name));
  // Apps that work with this server's address come first.
  const apps = [...APPS].sort((x, y) => reachable(y, b, reach) - reachable(x, b, reach));

  // Asks every few seconds whether an agent signed in that was not there before, and says so in
  // one tile that keeps its height: what is waited for, and under it first how it goes on, then
  // "Having trouble?", which opens what to check inside the tile. Later it stops and says so.
  // Coming back to this tab, pressing the main button or "Check again" asks at once and waits anew.
  //   picture  the line to the app: its dashes run while Olna listens
  //   trouble  what to check: [{ name, text, act }], act a button for the end of the row
  const waitFor = (name, picture, trouble) => {
    const before = new Set((state.status.agents || []).map((a) => a.id));
    const opened = Date.now();
    const mark = h('span', { cls: 'wait-mark', 'aria-hidden': 'true' });
    const said = h('div', { cls: 'wait-name', role: 'status' });
    const checks = h('div', { cls: 'wait-checks', id: 'connect-trouble' }, h('ul', {}, trouble.map((t) => h('li', {}, h('div', { cls: 'row-main' }, rowName(t.name), rowSub(t.text)), t.act))));
    const help = h('button', { cls: 'wait-help', type: 'button', id: 'connect-help', 'aria-expanded': 'false', 'aria-controls': checks.id }, 'Having trouble?');
    const again = h('button', { cls: 'btn btn-small', type: 'button', id: 'connect-again', hidden: true }, 'Check again');
    const el = h('div', { cls: 'live wait', id: 'connect-waiting' },
      h('div', { cls: 'wait-head' }, mark,
        h('div', { cls: 'row-main' }, said, h('div', { cls: 'swap wait-sub' }, h('span', { cls: 'swap-from' }, 'Continues once you approve'), h('span', { cls: 'swap-to' }, help))),
        again),
      checks);
    help.addEventListener('click', () => help.setAttribute('aria-expanded', String(el.classList.toggle('is-open'))));
    again.addEventListener('click', () => {
      // The button goes, so the focus moves to what stays.
      help.focus();
      wait();
    });
    const say = (listening) => {
      picture.classList.toggle('is-listening', listening);
      again.hidden = listening;
      mark.replaceChildren(listening ? spinner() : h('span', { cls: 'wait-ring' }));
      said.replaceChildren(h('span', {}, listening ? `Waiting for ${name}` : 'Nothing yet'));
    };
    const check = async () => {
      try {
        state.status = await api('/api/status');
      } catch {
        return;
      }
      const fresh = (state.status.agents || []).find((a) => !before.has(a.id));
      if (fresh && watch) connected(fresh.name);
    };
    wait = () => {
      // Already listening: only the end moves, so the words do not come in again.
      if (!watch || !again.hidden) say(true);
      clearInterval(watch);
      const since = Date.now();
      watch = setInterval(() => {
        if (Date.now() - opened >= HELP_AFTER_MS) el.classList.add('is-done');
        if (Date.now() - since < STOP_AFTER_MS) return void check();
        clearInterval(watch);
        say(false);
      }, 3000);
      check();
    };
    wait();
    window.addEventListener('focus', wait);
    return el;
  };

  // What to check when an app does not come: whether it is in already, what adds it, the sign-in.
  //   byHand  opens the other way, where there is one
  const troubleWith = ({ name, how }, byHand) => {
    const known = markOf(name) && (state.status.agents || []).find((a) => markOf(a.name) === markOf(name));
    const small = (text, onclick) => h('button', { cls: 'btn btn-small', type: 'button', onclick }, text);
    return [
      known && { name: `${known.name} is connected already`, text: 'If it can read Olna, you are done.', act: small('Done', done) },
      how === 'one-click' ? { name: `${name} did not open`, text: 'Check that it is installed, then add Olna again.', act: byHand && small('By hand', byHand) }
        : how === 'command' ? { name: 'The command failed', text: `Check that ${name} is installed, then run it again.` }
          : { name: 'It was not added', text: 'Check that you pasted all of it, then try again.' },
      { name: 'Olna did not open', text: `Find Olna in the settings of ${name} and sign in there.` },
    ].filter(Boolean);
  };

  function choose({ all = false, from, focus } = {}) {
    stop();
    const shown = all ? apps : apps.slice(0, APPS_FIRST);
    const rows = shown.map((app) => pressRow(`app-${app.id}`, tile(app.name), app.name, reachable(app, b, reach) ? EFFORT[app.how] : 'Needs a public address', () => steps(app, all)));
    if (all) rows.push(pressRow('app-other', tile(''), 'Another app', 'Anything that takes an address', () => other()));
    page('Connect an agent', 'Choose the app you talk to.', [
      h('ul', { cls: 'list', id: 'connect-apps' }, rows),
      !all && h('button', { cls: 'btn btn-quiet btn-block', type: 'button', id: 'connect-more', onclick: () => choose({ all: true, focus: `#app-${apps[APPS_FIRST].id}` }) }, 'More apps'),
    ], { actions: first, from, focus });
  }

  function steps(app, all) {
    stop();
    const g = connectGuide(app, b);
    const back = () => choose({ all, from: 'back', focus: `#app-${app.id}` });
    if (!reachable(app, b, reach)) {
      return page(`${g.name} cannot reach Olna yet`, `${g.name} connects from ${g.maker}'s servers, so Olna needs a public HTTPS address first. Apps on this computer, such as Claude Code and Cursor, work today.`, null, {
        picture: linkLine(g.name, 'is-todo'),
        back,
        actions: [h('a', { cls: 'btn btn-primary btn-block', href: MAKE_REACHABLE, target: '_blank', rel: 'noopener' }, 'Make it reachable')],
      });
    }
    const byKey = g.sign_in === 'key';
    const help = [...g.notes.map((note) => h('p', { cls: 'hint' }, note)), h('p', { cls: 'caption' }, g.verified ? 'Tried with Olna. ' : 'Not tried with Olna yet. ', outLink(g.docs[0], `${g.name} instructions`))];
    const copies = g.copy.map((c) => copyBlock(c.label, c.value));
    const act = g.link
      ? h('a', { cls: 'btn btn-primary btn-block', id: 'connect-open', href: g.link.href, onclick: () => wait?.(), ...(g.how === 'one-click' ? {} : { target: '_blank', rel: 'noopener' }) }, g.link.label)
      : byKey && onKey && h('button', { cls: 'btn btn-primary btn-block', type: 'button', onclick: onKey }, 'Make an agent key');
    const folds = g.link && g.how === 'one-click';
    const fold = more(folds && copies.length ? 'Do it by hand, and good to know' : 'Good to know', ...(folds ? copies : []), ...help);
    const byHand = () => {
      fold.open = true;
      fold.querySelector('summary').focus({ preventScroll: true });
      fold.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    };
    const picture = linkLine(g.name, 'is-todo');
    // "VS Code" is enough here; the title has the whole name.
    const short = { ...g, name: g.name.replace(/ \(.+\)$/, '') };
    return page(`Add Olna to ${g.name}`, null, [
      h('ol', { cls: 'do-steps' }, g.steps.map((step) => h('li', {}, step))),
      // With a button that does it, what there is to copy is the other way, and stays folded.
      ...(folds ? [] : copies),
      !byKey && waitFor(short.name, picture, troubleWith(short, copies.length > 0 && byHand)),
      fold,
    ], { picture, back, actions: [act].filter(Boolean) });
  }

  function other() {
    stop();
    const picture = linkLine('', 'is-todo');
    page('Add Olna to your app', 'Paste this address where your app asks for an MCP server or a connector. Olna then opens and asks you to approve it.', [
      copyField('Address', `${b}/mcp`),
      waitFor('your app', picture, troubleWith({ name: 'your app', how: 'settings' })),
      onKey && h('p', { cls: 'caption' }, 'Does your app not sign in? ', h('button', { cls: 'link', type: 'button', onclick: onKey }, 'Use a key instead')),
    ], { picture, back: () => choose({ all: true, from: 'back', focus: '#app-other' }) });
  }

  // The agent is in. What is left is one message, and the agent does the rest with the person.
  function connected(name) {
    stop();
    page(`${name} is connected`, 'Now send it one message. It sets itself up with you: it reads Olna first in every chat about your health, learns your goals and suggests targets.',
      h('p', { cls: 'say', id: 'set-up-next' }, SETUP_MESSAGE), {
        picture: linkLine(name, 'is-ok'),
        actions: [copyButton(SETUP_MESSAGE, { label: 'Copy the message', cls: 'btn btn-primary btn-block' }), h('button', { cls: 'btn btn-block', type: 'button', id: 'connect-done', onclick: done }, 'Done')],
      });
  }

  choose();
  return { stop };
}

// -------------------------------------------------------- keys and links

// Why a link with a key in it is the older way, in one sentence.
const KEY_LINK_WHY = 'The key is part of the address, so it shows up in the request logs of whoever hosts this server.';
const KEY_LINKS_OFF = 'Links with a key in them are turned off, so this key works in an Authorization header only.';

// One kind of key per direction: an agent reads with its key, a source sends with its own.
const KEYS = {
  read: {
    title: 'Agent keys',
    lead: 'For an agent that cannot sign in. A new key can read everything, including meals, the cycle and pregnancy, and change nothing. You can limit it afterwards with Access.',
    placeholder: 'For example Claude',
    name: 'Agent',
    button: 'Create agent link',
    empty: 'No agent key yet.',
    after: (b, t) => {
      const other = [
        copyField('MCP address without the key', `${b}/mcp`),
        copyField('Authorization header', `Bearer ${t}`, { secret: true }),
        copyField('OpenAPI schema, for agents without MCP', `${b}/openapi.json`),
      ];
      if (state.status.key_in_link === 'off') {
        return [
          h('p', {}, KEY_LINKS_OFF),
          ...other,
          h('p', { cls: 'caption' }, 'Shown once. Treat it like a password.'),
        ];
      }
      return [
        copyField('Agent link', `${b}/mcp/${t}`, { secret: true }),
        h('p', { cls: 'caption' }, 'Shown once. Treat it like a password.'),
        more('Where to paste it',
          h('p', { cls: 'hint' }, 'Choose “no authentication”: the key is in the link. In a browser the same link shows today’s briefing as text.'),
          h('ul', { cls: 'plain' },
            h('li', {}, 'Where your app asks for an MCP server or connector address, with no sign-in.'),
            h('li', {}, 'For your own bot, or an app that takes a header: the address and header below.'),
          ),
          ...other,
        ),
      ];
    },
  },
  write: {
    title: 'Send links',
    lead: 'For a script or another tracker. It can only send.',
    placeholder: 'For example Garmin script',
    name: 'Source',
    button: 'Create send link',
    empty: 'Nothing sends yet.',
    after: (b, t) => state.status.key_in_link === 'off' ? [
      h('p', {}, KEY_LINKS_OFF),
      copyField('Address', `${b}/ingest`),
      copyField('Authorization header', `Bearer ${t}`, { secret: true }),
      h('p', { cls: 'caption' }, 'Shown once. POST JSON with that header, as in the ', h('a', { href: '/openapi.json', target: '_blank', rel: 'noopener' }, 'OpenAPI schema'), '.'),
    ] : [
      copyField('Send link', `${b}/ingest/${t}`, { secret: true }),
      h('p', { cls: 'caption' }, 'Shown once. POST JSON to it, as in the ', h('a', { href: '/openapi.json', target: '_blank', rel: 'noopener' }, 'OpenAPI schema'), '.'),
    ],
  },
};

// ------------------------------------------------------- what an agent may read

// A box for each area an agent can read, with its name in plain words, and below those a box
// for each thing it may write (write: true, such as "write:memory"). Used on the approval
// screen and to change what an agent or a key may do later.
//   areas    [{ area, name, detail, checked, write }]
//   onChange called with the ticked read areas whenever a box changes
// Answers { el, value, reads, writes }: value() is every ticked box, reads() the read areas,
// writes() what it may write, without "write:" (["memory"]).
export function areaChoices(areas, { id = 'area', onChange } = {}) {
  const boxes = areas.map((a) => h('input', { type: 'checkbox', id: `${id}-${a.area.replace(':', '-')}`, name: a.area, checked: Boolean(a.checked), onchange: () => onChange?.(reads()) }));
  const ticked = (write) => boxes.filter((b, i) => b.checked && Boolean(areas[i].write) === write).map((b) => b.name);
  const reads = () => ticked(false);
  const writes = () => ticked(true).map((name) => name.replace(/^write:/, ''));
  const value = () => [...reads(), ...ticked(true)];
  const choice = (i) => h('label', { cls: 'check', for: boxes[i].id }, boxes[i], h('span', { cls: 'area-choice' }, h('strong', {}, areas[i].name), h('span', { cls: 'hint' }, areas[i].detail)));
  const indexes = (write) => areas.map((a, i) => (Boolean(a.write) === write ? i : -1)).filter((i) => i >= 0);
  const el = h('div', { cls: 'stack' },
    h('fieldset', { cls: 'area-choices' }, h('legend', { cls: 'field-label' }, 'It may read'), h('div', { cls: 'area-list' }, indexes(false).map(choice))),
    indexes(true).length > 0 && h('fieldset', { cls: 'area-choices' }, h('legend', { cls: 'field-label' }, 'It may also'), h('div', { cls: 'area-list' }, indexes(true).map(choice))),
  );
  return { el, value, reads, writes };
}

// "sleep, workouts and readings", or "everything".
function readsText(list) {
  const known = state.status.areas || [];
  if (list == null || (known.length && known.every((a) => list.includes(a.area)))) return 'everything';
  const names = list.map((area) => known.find((a) => a.area === area)?.short ?? area);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

// One line of the activity log: what was read or changed, by whom and when, and whether it was
// refused. A change an agent made has an Undo button.
const HOW = { mcp: 'MCP', rest: 'API', link: 'text link' };
function activityRow(e, { withName = true } = {}) {
  const area = e.write ? (e.area === 'settings' ? 'Changed your settings' : 'Changed what it remembers') : (state.status.areas || []).find((a) => a.area === e.area)?.name;
  const outcome = e.outcome === 'refused' ? 'Refused' : e.outcome === 'error' ? 'Failed' : e.write ? (e.undone ? 'Undone' : 'Changed') : bytes(e.bytes);
  const how = e.how === 'link' ? HOW.link : `${HOW[e.how] ?? e.how} ${e.what}`;
  const undo = e.write && !e.undone && e.outcome === 'ok' && h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `Undo: ${e.summary || e.what}` }, 'Undo');
  if (undo) {
    undo.addEventListener('click', () => busy(undo, async () => {
      try {
        const { done } = await api(`/api/activity/${e.id}/undo`, { method: 'POST', body: {} });
        toast(done);
        undo.replaceWith(h('span', { cls: 'row-sub' }, 'Undone'));
      } catch (err) {
        toast(err.message, { error: true });
      }
    }));
  }
  return h('li', { cls: 'row' },
    h('div', { cls: 'row-main' },
      rowName(area ?? e.what),
      rowSub([withName && e.who.name, e.summary, how, ago(e.at)].filter(Boolean).join(' · ')),
    ),
    undo || h('span', { cls: e.outcome === 'ok' ? 'row-sub' : 'badge is-warn' }, e.outcome !== 'ok' && h('span', { cls: 'badge-mark', 'aria-hidden': 'true' }), outcome),
  );
}

// The newest reads, of everyone or of one agent or key ("a3" or "5").
function activityList(who = null, { withName = !who } = {}) {
  return lazy(
    () => api(`/api/activity?limit=50${who ? `&who=${encodeURIComponent(who)}` : ''}`),
    ({ entries }) => (entries.length
      ? h('ul', { cls: 'list' }, entries.map((e) => activityRow(e, { withName })))
      : h('div', { cls: 'empty empty-small' }, who ? 'It has not read anything yet.' : 'No agent or key has read anything yet.')),
  );
}

export function openActivity() {
  openDialog('Activity', h('div', { cls: 'stack' }, h('p', { cls: 'hint' }, 'What agents and keys read and changed, newest first. Olna keeps this for 400 days. It shows what was asked for, never the answer. What an agent saved can be undone here.'), activityList()));
}

// The boxes for what one agent or key may read and do, with Save. A key made for a website
// keeps its list; that is changed with node hale allow.
//   item   an agent from status.agents (kind 'agent') or a read key from status.tokens
//   saved  called after saving, with the place for a short "Saved"
// Answers { el, save, note }: the caller places the button. It wakes up when something changed.
function accessForm(item, kind, saved) {
  const id = kind === 'agent' ? `a${item.id}` : String(item.id);
  const save = h('button', { cls: `btn btn-primary${kind === 'agent' ? ' btn-block' : ''}`, type: 'submit', form: `access-form-${id}`, disabled: true }, 'Save');
  const note = savedMark();
  const error = h('p', { cls: 'error', role: 'alert' });
  let part;
  if (item.limited_to) {
    part = h('p', {}, `Made for a website: it reads ${item.limited_to.join(', ')} through the API, and nothing else. Change the list with `, h('code', {}, `node hale allow ${id} <list>`), '.');
  } else {
    // What it may write is a box of its own below the areas, unticked unless it was allowed.
    const writes = (state.status.writes || []).map((w) => ({ ...w, checked: (item.writes || []).includes(w.area.replace(/^write:/, '')) }));
    const choices = areaChoices([...(state.status.areas || []).map((a) => ({ ...a, checked: item.areas == null || item.areas.includes(a.area) })), ...writes], {
      id: `access-${id}`,
      onChange: (list) => {
        save.disabled = list.length === 0 || String(choices.value()) === before;
        error.textContent = list.length ? '' : 'Tick at least one. To stop it reading anything, revoke it.';
      },
    });
    const before = String(choices.value());
    part = h('form', { cls: 'stack', id: `access-form-${id}` }, choices.el, error);
    part.addEventListener('submit', (e) => {
      e.preventDefault();
      busy(save, async () => {
        try {
          const writing = choices.writes();
          await api(kind === 'agent' ? `/api/oauth/grants/${item.id}` : `/api/tokens/${item.id}`, { method: 'PUT', body: { areas: choices.reads(), writes: writing.length ? writing : 'none' } });
          await saved(note);
        } catch (err) {
          error.textContent = err.message;
        }
      });
    });
  }
  return { el: h('div', { cls: 'stack' }, part, h('p', { cls: 'hint' }, 'A change counts from its next request.')), save: item.limited_to ? null : save, note };
}

// What one key may read, and what it read lately.
function openAccess(key, redraw) {
  const { el, save, note } = accessForm(key, 'key', async (said) => {
    flash(said, 'Saved');
    await redraw();
  });
  openDialog(key.name, h('div', { cls: 'stack' },
    el,
    save && h('div', { cls: 'inline-form' }, save, note),
    h('section', { cls: 'stack' }, h('h3', { cls: 'eyebrow' }, 'Recent activity'), activityList(String(key.id))),
  ));
}

// A row for a phone or a key, with the button that ends its access. manage: opens what it may
// read and what it read.
function accessRow(name, meta, revoke, redraw, manage = null) {
  const access = manage && h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': `What ${name} may read`, onclick: manage }, 'Access');
  return h('li', { cls: 'row conn' }, h('div', { cls: 'row-main conn-main' }, h('div', { cls: 'row-name conn-name' }, name), h('div', { cls: 'row-sub conn-meta' }, meta)), access, revokeButton(name, revoke, redraw, 'btn btn-small btn-quiet-danger'));
}
// Ending access cannot be taken back, so it asks first.
function revokeButton(name, revoke, done, cls) {
  const button = h('button', { cls, type: 'button', 'aria-label': `Revoke ${name}` }, 'Revoke');
  button.addEventListener('click', async () => {
    if (!(await confirmAction({ title: `Revoke ${name}?`, body: 'It stops working immediately. To use it again, you have to connect it again.', action: 'Revoke', danger: true }))) return;
    busy(button, async () => {
      try {
        await revoke();
        toast(`${name} revoked`);
        await done();
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
  });
  return button;
}
// A read key made for a website (node hale read-key) says what it is limited to.
// What it may change as well as read: " · may remember · may change settings".
const WRITE_META = { memory: 'may remember', settings: 'may change settings' };
const remembers = (x) => (x.writes || []).map((w) => ` · ${WRITE_META[w] ?? `may write ${w}`}`).join('');
const canDo = (t) => (t.scope === 'write' ? 'Can only send data' : t.limited_to ? `Can only read ${t.limited_to.join(', ')}` : `Can read ${readsText(t.areas)}${remembers(t)}`);
const tokenRow = (t, redraw) => accessRow(t.name, `${canDo(t)} · ${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'}`, () => api(`/api/tokens/${t.id}`, { method: 'DELETE' }), redraw, t.scope === 'read' ? () => openAccess(t, redraw) : null);

// ----------------------------------------------------------------- agents

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
// An agent is drawn as the app it is: the app's own mark (agent-marks.js), in the colour of the
// text. An app without one gets the first letter of its name, so two of them still differ.
export function agentMark(name, size = 18) {
  const mark = MARKS[markOf(name)];
  if (mark) return h('svg', { cls: 'agent-mark', viewBox: '0 0 24 24', width: size, height: size, 'fill-rule': 'evenodd', 'aria-hidden': 'true' }, mark.map(([d, opacity]) => h('path', { d, 'fill-opacity': opacity })));
  const letter = letterOf(name);
  return letter ? h('span', { cls: 'agent-letter', 'aria-hidden': 'true' }, letter) : icon('agent', size);
}
const agentTile = (a, cls = '', size = 18) => h('span', { cls: `row-icon ${cls}${a.always_on ? ' is-on' : ''}` }, agentMark(a.name, size));
// Olna, a line, and the app it is linked to. state: 'is-todo' (a dashed line) or 'is-ok' (a line
// that is drawn, with a tick on it).
export function linkLine(name, state = '') {
  return h('div', { cls: `link-line ${state}`, 'aria-hidden': 'true' },
    h('img', { cls: 'flow-mark', src: '/icon.svg', alt: '', width: 40, height: 40 }),
    h('span', { cls: 'link-wire' }, state === 'is-ok' && h('span', { cls: 'link-mark' }, icon('check', 16))),
    h('span', { cls: 'link-end' }, agentMark(name, 22)));
}
// What always on does, as a chat: you ask, it reads Olna, and the answer knows about your night.
const chatPicture = () => h('div', { cls: 'chat-picture', role: 'img', 'aria-label': 'An example. You ask: Should I train hard today? It reads Olna, and answers: You slept 5h40, so keep it easy.' },
  h('span', { cls: 'bubble is-you' }, 'Should I train hard today?'),
  h('span', { cls: 'chat-read' }, h('img', { src: '/icon.svg', alt: '', width: 16, height: 16 }), 'Read Olna'),
  h('span', { cls: 'bubble' }, 'You slept 5h40, so keep it easy.'));
// Where to paste it, one line per press: Settings, Personalization, Custom instructions.
// An app that is not known here keeps its instructions somewhere in its settings.
const pathPicture = (app) => h('ol', { cls: 'path-picture' }, (app.id ? app.where : 'Settings › Your own instructions').split(' › ').map((part) => h('li', {}, part)));
const lastUsed = (a) => (a.last_used ? `last used ${ago(a.last_used)}` : 'not used yet');
// A row that opens a page of the sheet: an icon, a name, a line under it and, at the end, how it stands.
const pressRow = (id, mark, name, sub, open, stands = null) => h('li', { cls: 'row-link' }, h('button', { cls: 'row-press', type: 'button', id, onclick: open },
  mark,
  h('span', { cls: 'row-main' }, h('span', { cls: 'row-name conn-name' }, name), h('span', { cls: 'row-sub conn-meta' }, sub)),
  stands && h('span', { cls: 'row-sub' }, stands),
  h('span', { cls: 'row-chevron' }, icon('chevron'))));
const blockButton = (label, id, look = 'btn-primary') => h('button', { cls: `btn ${look} btn-block`, type: 'button', id }, label);

// The agents that signed in: one line each. What there is to know or change about one is a page
// of the same sheet, and so is each thing on that page. The arrow goes back one page.
function openAgents() {
  let sheet = null;
  const load = async () => (state.status = await api('/api/status'));
  // Waiting for an agent to say it set itself up: asked every few seconds, on that one page.
  let watch = null;
  const stopWatch = () => (clearInterval(watch), (watch = null));
  // Read again on every page, so a page never shows what was true before a change.
  const agentOf = (id) => (state.status.agents || []).find((a) => a.id === id);

  const listPage = () => {
    const agents = state.status.agents || [];
    return h('div', { id: 'connected-agents' }, agents.length
      ? h('ul', { cls: 'list' }, agents.map((a) => pressRow(`agent-${a.id}`, agentTile(a), a.name, capital([a.always_on && (a.setup?.current === false ? 'always on, older instructions' : 'always on'), lastUsed(a)].filter(Boolean).join(' · ')), () => showAgent(a.id))))
      : h('div', { cls: 'empty empty-small' }, 'No agent has signed in yet.'));
  };
  const another = () => [h('button', { cls: 'btn btn-block', type: 'button', onclick: () => (sheet.close(), openConnectAgent()) }, 'Connect another agent')];
  const showList = (focus) => (stopWatch(), sheet.show('Agents', listPage(), { actions: another(), from: 'back', focus }));

  // from, focus: where the person came from, when this page is shown again.
  function showAgent(id, { from, focus } = {}) {
    const a = agentOf(id);
    if (!a) return showList();
    const back = () => showAgent(id, { from: 'back', focus: '#agent-access' });
    const saved = async () => {
      await load();
      back();
      toast('Saved');
    };
    const mark = (name) => h('span', { cls: 'row-icon' }, icon(name, 18));
    const access = () => {
      const { el, save } = accessForm(a, 'agent', saved);
      sheet.show('What it can read', el, { back, actions: [save] });
    };
    sheet.show(a.name, [
      h('p', { cls: 'sheet-lead' }, `Connected ${dateText(a.created)}`),
      h('ul', { cls: 'list' },
        pressRow('agent-always-on', mark('pulse'), 'Always on', 'Knows how you are doing before you ask', async () => (await load().catch(() => {}), showAlwaysOn(id)), a.always_on ? 'On' : 'Off'),
        pressRow('agent-access', mark('key'), 'What it can read', `${capital(readsText(a.areas))}${remembers(a)}`, access),
        pressRow('agent-activity', mark('activity'), 'Recent activity', capital(lastUsed(a)), () => sheet.show('Recent activity', activityList(`a${id}`), { back: () => showAgent(id, { from: 'back', focus: '#agent-activity' }) })),
      ),
    ], {
      picture: agentTile(a, 'agent-tile', 28),
      back: () => showList(`#agent-${id}`),
      from,
      focus,
      actions: [revokeButton(a.name, () => api(`/api/oauth/grants/${id}`, { method: 'DELETE' }), async () => {
        await load();
        showList();
      }, 'btn btn-quiet-danger btn-block')],
    });
  }

  // Always on: the agent knows how you are doing at the start of every chat, before you ask. A
  // chat app gets a text to paste; an app on this computer gets a key for its plugin. Every page
  // is a picture, a title, a line and one button, and the button leads to the next page.
  function showAlwaysOn(id, from) {
    const a = agentOf(id);
    if (!a) return showList();
    const app = alwaysOnFor(a.name);
    const on = a.always_on === app.kind;
    const toAgent = () => showAgent(id, { from: 'back', focus: '#agent-always-on' });
    const intro = () => showAlwaysOn(id, 'back');
    const error = h('p', { cls: 'error', role: 'alert' });
    const page = (title, lead, body, options) => {
      error.textContent = '';
      stopWatch();
      sheet.show(title, [lead && h('p', { cls: 'sheet-lead' }, lead), body, error], options);
    };
    const press = (button, run) => (button.addEventListener('click', run), button);
    // Runs a change on the server, and then what comes after it. An error stays on this page.
    const change = (button, body, then) => press(button, () => busy(button, async () => {
      error.textContent = '';
      try {
        const done = await api(`/api/oauth/grants/${id}/always-on`, { method: 'PUT', body });
        await load();
        then(done);
      } catch (err) {
        error.textContent = err.message;
      }
    }));
    const untried = !app.verified && h('p', { cls: 'caption' }, `We have not tried this with ${app.name} yet. `, outLink(app.href, 'Read the steps'));
    const finished = (lead) => page(`${a.name} is always on`, lead, null, { picture: linkLine(a.name, 'is-ok'), actions: [press(blockButton('Done', 'always-on-done'), toAgent)] });
    const turnOff = blockButton('Turn off', 'always-on-off', 'btn-quiet-danger');

    if (app.kind === 'line') {
      const does = `${a.name} reads Olna first in every chat about your health.`;
      const text = standingInstructions();
      // Copies, and goes on; when the browser refuses, the text is shown and selected instead.
      const copyThen = (value, next, refused) => async () => {
        try {
          await navigator.clipboard.writeText(value);
          next();
        } catch {
          refused();
        }
      };
      const select = (id) => getSelection().selectAllChildren(sheet.el.querySelector(id));
      const textBox = (id, value) => h('div', { cls: 'field-box is-text' }, h('p', { id, tabindex: '0' }, value));

      if (on) {
        const set = a.setup;
        const self = set?.by === 'agent';
        // Olna cannot take the instructions out of the app, so the person is told how.
        const removed = self
          ? () => page('Now tell it to stop', `${a.name} keeps reading Olna first until it forgets its instructions. Send it this message.`, textBox('always-on-stop', STOP_MESSAGE), { actions: [copyButton(STOP_MESSAGE, { label: 'Copy the message', cls: 'btn btn-primary btn-block' }), press(blockButton('Done', 'always-on-done', ''), toAgent)] })
          : () => page('Now remove the text', `${a.name} keeps reading Olna first until you take the text out here.`, null, { picture: pathPicture(app), actions: [press(blockButton('Done', 'always-on-done'), toAgent)] });
        change(turnOff, { on: false }, removed);
        const how = self ? ` It set itself up on ${dateText(Date.parse(set.at) / 1000)}${set.daily ? ', and checks in once a day' : ''}.` : '';
        if (set?.current === false) {
          return page('Always on', `${does}${how} Olna has newer instructions for it: send it one message.`, textBox('always-on-update-text', UPDATE_MESSAGE), {
            picture: linkLine(a.name, 'is-ok'),
            back: toAgent,
            from,
            actions: [copyButton(UPDATE_MESSAGE, { label: 'Copy the message', cls: 'btn btn-primary btn-block' }), turnOff],
          });
        }
        return page('Always on', `${does}${how}`, null, { picture: linkLine(a.name, 'is-ok'), back: toAgent, from, actions: [!self && copyButton(text, { label: 'Copy the text again', cls: 'btn btn-block' }), turnOff].filter(Boolean) });
      }

      // The agent sets itself up: one message, and this page sees when it is done.
      const send = () => {
        page(`Send it to ${app.name}`, 'Paste the message in a chat and answer its questions. This page changes when it is done.', h('p', { cls: 'live', id: 'always-on-waiting', role: 'status' }, spinner(), `Waiting for ${a.name}`), {
          picture: linkLine(a.name, 'is-todo'),
          back: intro,
          actions: [copyButton(SETUP_MESSAGE, { label: 'Copy again', cls: 'btn btn-quiet btn-block' })],
        });
        watch = setInterval(async () => {
          try {
            await load();
          } catch {
            return;
          }
          if (agentOf(id)?.always_on !== 'line') return;
          finished(`It set itself up. Start a new chat and ask: ${TEST_PROMPT}`);
        }, 3000);
      };
      const showMessage = () => {
        page('The message', 'Your browser blocked copying. The message is selected, so you can copy it yourself.', textBox('always-on-message', SETUP_MESSAGE), { back: intro, actions: [press(blockButton('I copied it', 'always-on-copied'), send)] });
        select('#always-on-message');
      };

      // By hand, for an app that cannot run the setup: the text, where it goes, and your word.
      const paste = () => page(`Paste it in ${app.name}`, 'Open this in the app, paste the text and save.', null, {
        picture: pathPicture(app),
        back: () => showText(),
        actions: [
          change(blockButton('I pasted it', 'always-on-pasted'), { on: true, how: 'line' }, () => finished(`Start a new chat and ask: ${TEST_PROMPT}`)),
          copyButton(text, { label: 'Copy again', cls: 'btn btn-quiet btn-block' }),
          untried,
        ],
      });
      const showText = (why) => {
        page('The text', why || `For an app that cannot set itself up. ${app.name} keeps this text with its instructions.`, textBox('always-on-line', text), {
          back: intro,
          actions: [why ? press(blockButton('I copied it', 'always-on-text-copied'), paste) : press(blockButton('Copy the text', 'always-on-copy-text'), copyThen(text, paste, () => (showText('Your browser blocked copying. The text is selected, so you can copy it yourself.'), select('#always-on-line'))))],
        });
      };
      return page('Always on', `${does} Send it one message and it sets itself up with you.`, null, {
        picture: chatPicture(),
        back: toAgent,
        from,
        actions: [press(blockButton('Copy the message', 'always-on-go'), copyThen(SETUP_MESSAGE, send, showMessage)), press(blockButton('Do it yourself', 'always-on-text', 'btn-quiet'), () => showText())],
      });
    }

    // An app on this computer: turning it on makes the key its plugin reads with, shown once.
    const does = `${a.name} gets your briefing and profile at the start of every session.`;
    const setUp = ({ key }) => {
      const install = (side) => page(app.run ? `Run this in ${app.name}` : `Add Olna to ${app.name}`, app.run ? 'Two lines, one after the other. They add the Olna plugin.' : 'It takes a small hook. The steps open in a new tab.',
        app.run ? h('div', { cls: 'field-box' }, h('code', { cls: 'agent-text', tabindex: '0' }, app.run), copyButton(app.run)) : h('p', { cls: 'sheet-lead' }, outLink(app.href, `Read the steps for ${app.name}`)),
        { from: side, actions: [press(blockButton('Next', 'always-on-next'), keys)] });
      const keys = () => page('Paste the address and the key', `${app.name} asks for both. The key is shown only once.`,
        [h('div', { cls: 'stack' }, copyField('Address', state.status.base_url), copyField('Key', key, { secret: true })), h('p', { cls: 'caption' }, 'The key reads your briefing and profile, and nothing else.')],
        { back: () => install('back'), actions: [press(blockButton('I pasted them', 'always-on-pasted'), () => finished('Start a new session and ask how you slept.'))] });
      install();
    };
    const turnOn = change(blockButton(on ? 'Make a new key' : 'Turn on', 'always-on-go', on ? '' : 'btn-primary'), { on: true, how: 'key' }, setUp);
    if (!on) return page('Always on', does, null, { picture: chatPicture(), back: toAgent, from, actions: [turnOn, untried] });
    change(turnOff, { on: false }, () => {
      toAgent();
      toast(`Always on is off for ${a.name}. Its key no longer works.`);
    });
    return page('Always on', `${does} Lost the key? A new one replaces it.`, null, { picture: linkLine(a.name, 'is-ok'), back: toAgent, from, actions: [turnOn, turnOff] });
  }

  sheet = openDialog('Agents', listPage(), { actions: another(), onClose: () => (stopWatch(), refresh(true).catch(() => {})) });
}

// A sheet whose list is drawn again after something in it changes. Closing it redraws the page.
function listSheet(title, draw, actions) {
  const box = h('div', { cls: 'stack' });
  const redraw = async () => {
    state.status = await api('/api/status');
    box.replaceChildren(...draw(redraw));
  };
  box.replaceChildren(...draw(redraw));
  return openDialog(title, box, { actions, onClose: () => refresh(true).catch(() => {}) });
}

export function openPair() {
  const panel = pairPanel();
  openDialog('Pair iPhone', panel.el, {
    onClose: () => {
      panel.stop();
      refresh(true).catch(() => {});
    },
  });
}

// Connecting an agent from Connections: the pages of connectFlow, in one sheet.
export function openConnectAgent() {
  let flow = null;
  const sheet = openDialog('Connect an agent', h('div'), { onClose: () => (flow?.stop(), refresh(true).catch(() => {})) });
  flow = connectFlow({
    show: (title, lead, body, options) => sheet.show(title, [lead && h('p', { cls: 'sheet-lead' }, lead), body], options),
    onKey: () => (sheet.close(), openKeys('read')),
    done: () => sheet.close(),
  });
}

function openSenders() {
  let sheet = null;
  const another = h('button', { cls: 'btn', type: 'button', onclick: () => (sheet.close(), openPair()) }, 'Pair another iPhone');
  sheet = listSheet('Phones and other senders', (redraw) => {
    const list = state.status.tokens.filter((t) => t.scope === 'write');
    return [list.length ? h('ul', { cls: 'list' }, list.map((t) => tokenRow(t, redraw))) : h('div', { cls: 'empty empty-small' }, 'Nothing sends yet.')];
  }, [another]);
}

// The keys of one direction, and the form that makes a new one. A new key is shown once, in
// place of the form.
function openKeys(scope) {
  const def = KEYS[scope];
  listSheet(def.title, (redraw) => {
    const list = state.status.tokens.filter((t) => t.scope === scope);
    const made = h('div', { cls: 'stack' });
    const name = h('input', { type: 'text', id: `key-name-${scope}`, placeholder: def.placeholder, maxlength: 40, autocomplete: 'off' });
    const create = h('button', { cls: 'btn btn-primary', type: 'submit' }, def.button);
    const error = h('p', { cls: 'error', role: 'alert' });
    const form = h('form', { cls: 'stack' },
      h('p', { id: 'key-link' }, def.lead, ' ', state.status.key_in_link === 'off' ? 'Links with a key in them are turned off, so the key works in an Authorization header only.' : KEY_LINK_WHY),
      h('div', { cls: 'field' }, h('label', { cls: 'field-label', for: name.id }, 'Name'), h('div', { cls: 'inline-form' }, name, create)),
      error,
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      error.textContent = '';
      busy(create, async () => {
        try {
          const t = await api('/api/tokens', { method: 'POST', body: { name: name.value.trim() || def.name, scope } });
          form.replaceWith(made);
          made.replaceChildren(...def.after(state.status.base_url, t.token));
        } catch (err) {
          error.textContent = err.message;
        }
      });
    });
    // Sending keys are listed with the phones; here only the keys that read.
    return [scope === 'read' && list.length > 0 && h('ul', { cls: 'list' }, list.map((t) => tokenRow(t, redraw))), form].filter(Boolean);
  });
}

// ------------------------------------------------------------ connections

// Whether "Advanced" is open stays as the person left it while the page redraws.
let advancedOpen = false;

// Three rows: what sends, what reads, and Fitbit. Each says how it stands and has one button.
export function renderConnections() {
  const tokens = state.status.tokens;
  const senders = tokens.filter((t) => t.scope === 'write');
  const agents = state.status.agents || [];
  const keys = tokens.filter((t) => t.scope === 'read');
  const newest = (list, field) => list.reduce((n, x) => Math.max(n, x[field] || 0), 0);
  const act = (label, name, run) => h('button', { cls: 'btn btn-small', type: 'button', 'aria-label': name, onclick: run }, label);
  const item = (glyph, name, sub, button) => h('li', { cls: 'row conn' }, h('span', { cls: 'row-icon' }, icon(glyph, 18)), h('div', { cls: 'row-main' }, rowName(name), rowSub(sub)), button);
  const fitbit = fitbitRow();

  const keyLinks = h('input', { type: 'checkbox', role: 'switch', cls: 'switch', id: 'key-in-link', checked: state.status.key_in_link !== 'off' });
  const keyLinksNote = savedMark();
  keyLinks.addEventListener('change', async () => {
    // Turning it off breaks links that were given out, so that is said first.
    if (!keyLinks.checked && !(await confirmAction({ title: 'Turn off links with a key in them?', body: 'This goes for agent links and send links alike. A key then works in an Authorization header only, and links you gave out before stop working. The iPhone app is not affected.', action: 'Turn off' }))) {
      keyLinks.checked = true;
      return;
    }
    try {
      state.status.key_in_link = (await api('/api/key-in-link', { method: 'PUT', body: { enabled: keyLinks.checked } })).key_in_link;
      flash(keyLinksNote, 'Saved');
    } catch (err) {
      keyLinks.checked = !keyLinks.checked;
      flash(keyLinksNote, err.message, true);
    }
  });

  return page('connections', pageHead('Connections'),
    h('ul', { cls: 'list' },
      item('phone', 'iPhone',
        senders.length ? `${senders[0].name}${senders.length > 1 ? ` and ${senders.length - 1} more` : ''} · ${newest(senders, 'last_used') ? `active ${ago(newest(senders, 'last_used'))}` : 'not used yet'}` : 'Not paired',
        senders.length ? act('Manage', 'Manage phones', openSenders) : act('Pair', 'Pair iPhone', openPair)),
      item('agent', 'Agents',
        agents.length ? `${plural(agents.length, 'agent')} · ${newest(agents, 'last_used') ? `last used ${ago(newest(agents, 'last_used'))}` : 'not used yet'}` : 'None connected',
        agents.length ? act('Manage', 'Manage agents', openAgents) : act('Connect', 'Connect agent', openConnectAgent)),
      fitbit.row,
      item('activity', 'Activity', 'What agents and keys read and changed, and when', act('Show', 'Show activity', openActivity)),
    ),
    fitbit.note,
    h('details', { cls: 'more', id: 'advanced', open: advancedOpen, ontoggle: (e) => (advancedOpen = e.target.open) },
      h('summary', {}, 'Advanced'),
      h('div', { cls: 'more-body' },
        h('ul', { cls: 'list' },
          row([rowName('Agent keys'), rowSub(keys.length ? `${plural(keys.length, 'key')} · for agents that cannot sign in` : 'For agents that cannot sign in')], act(keys.length ? 'Manage' : 'Create', 'Agent keys', () => openKeys('read'))),
          row([rowName('Send links'), rowSub('For a script or another tracker that sends JSON')], act('Create', 'Send links', () => openKeys('write'))),
          row([h('label', { cls: 'row-name', for: 'key-in-link' }, 'Allow links with a key in them'), rowSub(KEY_LINK_WHY)], keyLinksNote, keyLinks),
        ),
      ),
    ),
  );
}
