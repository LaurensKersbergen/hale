import { api, state, refresh, plural, ago, dateText, page, pageHead, row, rowName, rowSub, savedMark, flash, more } from './core.js';
import { h, icon, busy, copyButton, copyField, openDialog, confirmAction, toast } from './ui.js';
import { APPS, APP_GROUPS, connectGuide, reachable } from './agents.js';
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

  const setStatus = (kind, text) => statusLine.replaceChildren(h('span', { cls: `pulse ${kind}`, 'aria-hidden': 'true' }), text);

  async function newCode() {
    try {
      const p = await api('/api/pairing', { method: 'POST', body: {} });
      const matrix = qrMatrix(p.link);
      if (matrix) {
        const { d, size } = qrPath(matrix);
        qrBox.replaceChildren(h('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': 'Pairing code for the Olna iPhone app' }, h('path', { d })));
      } else {
        qrBox.replaceChildren(h('p', { cls: 'caption' }, 'This server address is too long for a code. Type the details in the app instead.'));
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

// The steps for one app, with this server's address in them (agents.js has them all).
function appGuide(app, onKey) {
  const { base_url: b, reach } = state.status;
  const g = connectGuide(app, b);
  const away = !reachable(app, b, reach);
  return [
    away && h('p', { cls: 'notice is-warn' }, `${g.name} reaches Olna from ${g.maker}'s servers, which need a public HTTPS address. `, outLink(MAKE_REACHABLE, 'Make it reachable'), ' first.'),
    g.link && h('a', { cls: 'btn', href: g.link.href, ...(g.how === 'one-click' ? {} : { target: '_blank', rel: 'noopener' }) }, g.link.label),
    h('ol', { cls: 'plain' }, g.steps.map((step, i) => h('li', {}, `${i + 1}. ${step}`))),
    g.sign_in === 'key' && onKey && h('p', {}, h('button', { cls: 'link', type: 'button', onclick: onKey }, 'Make an agent key')),
    ...g.copy.filter((c) => c.value !== g.mcp_url).map((c) => copyBlock(c.label, c.value)),
    ...g.notes.map((note) => h('p', { cls: 'hint' }, note)),
    h('p', { cls: 'caption' }, g.verified ? 'Tried with Olna. ' : 'Not tried with Olna yet. ', outLink(g.docs[0], `${g.name} instructions`)),
  ];
}

// An agent signs in: it gets the plain address, and the person approves it on this page. The
// chooser below it shows the steps for one app at a time.
export function agentPanel({ onKey } = {}) {
  const { base_url: b, reach } = state.status;
  const cloudOff = APPS.some((a) => !reachable(a, b, reach));
  const notice = cloudOff && h('p', { cls: 'notice is-warn' }, 'This server has no public HTTPS address yet, so apps in the cloud such as Claude and ChatGPT cannot reach it. Apps on this computer can, such as Claude Code and Cursor. ', outLink(MAKE_REACHABLE, 'Make it reachable'));
  const useKey = onKey && h('p', { cls: 'caption' }, h('button', { cls: 'link', type: 'button', onclick: onKey }, 'Use a key instead'));
  const guide = h('div', { cls: 'stack' });
  const choose = h('select', { id: 'agent-app' },
    h('option', { value: '' }, 'Choose your app'),
    APP_GROUPS.map((group) => h('optgroup', { label: group }, APPS.filter((a) => a.group === group).map((a) => h('option', { value: a.id }, a.name)))),
  );
  choose.addEventListener('change', () => {
    const app = APPS.find((a) => a.id === choose.value);
    guide.replaceChildren(...(app ? appGuide(app, onKey) : []).filter(Boolean));
    // Once an app is chosen, its own steps say whether it can reach this server.
    if (notice) notice.hidden = Boolean(app);
  });
  return {
    el: h('div', { cls: 'stack agent' },
      copyField('MCP address', `${b}/mcp`),
      h('p', { cls: 'hint' }, 'Paste it into your agent as a connector. It can only read.'),
      notice,
      h('div', { cls: 'field' }, h('label', { cls: 'field-label', for: choose.id }, 'Steps for your app'), choose),
      guide,
      useKey,
    ),
  };
}

// -------------------------------------------------------- keys and links

// Why a link with a key in it is the older way, in one sentence.
const KEY_LINK_WHY = 'The key is part of the address, so it shows up in the request logs of whoever hosts this server.';
const KEY_LINKS_OFF = 'Links with a key in them are turned off, so this key works in an Authorization header only.';

// One kind of key per direction: an agent reads with its key, a source sends with its own.
const KEYS = {
  read: {
    title: 'Agent keys',
    lead: 'For an agent that cannot sign in. It can only read.',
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

// A row for something that has access, with the button that ends it. Ending cannot be taken
// back, so it asks first.
function accessRow(name, meta, revoke, redraw) {
  const button = h('button', { cls: 'btn btn-small btn-quiet-danger', type: 'button', 'aria-label': `Revoke ${name}` }, 'Revoke');
  button.addEventListener('click', async () => {
    if (!(await confirmAction({ title: `Revoke ${name}?`, body: 'It stops working immediately.', action: 'Revoke', danger: true }))) return;
    busy(button, async () => {
      try {
        await revoke();
        toast(`${name} revoked`);
        await redraw();
      } catch (err) {
        toast(err.message, { error: true });
      }
    });
  });
  return h('li', { cls: 'row conn' }, h('div', { cls: 'row-main conn-main' }, h('div', { cls: 'row-name conn-name' }, name), h('div', { cls: 'row-sub conn-meta' }, meta)), button);
}
// A read key made for a website (node hale read-key) says what it is limited to.
const canDo = (t) => (t.scope === 'write' ? 'Can only send data' : t.limited_to ? `Can only read ${t.limited_to.join(', ')}` : 'Can only read');
const tokenRow = (t, redraw) => accessRow(t.name, `${canDo(t)} · ${t.last_used ? `active ${ago(t.last_used)}` : 'not used yet'}`, () => api(`/api/tokens/${t.id}`, { method: 'DELETE' }), redraw);
// Agents that signed in: the name the app gave, when it connected, when it last read.
const agentRow = (a, redraw) => accessRow(a.name, `Can only read · connected ${dateText(a.created)} · ${a.last_used ? `last used ${ago(a.last_used)}` : 'not used yet'}`, () => api(`/api/oauth/grants/${a.id}`, { method: 'DELETE' }), redraw);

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

export function openConnectAgent() {
  let dialog = null;
  dialog = openDialog('Connect an agent', agentPanel({ onKey: () => (dialog.close(), openKeys('read')) }).el, { onClose: () => refresh(true).catch(() => {}) });
}

function openSenders() {
  let sheet = null;
  const another = h('button', { cls: 'btn', type: 'button', onclick: () => (sheet.close(), openPair()) }, 'Pair another phone');
  sheet = listSheet('Phones and other senders', (redraw) => {
    const list = state.status.tokens.filter((t) => t.scope === 'write');
    return [list.length ? h('ul', { cls: 'list' }, list.map((t) => tokenRow(t, redraw))) : h('div', { cls: 'empty empty-small' }, 'Nothing sends yet.')];
  }, [another]);
}

function openAgents() {
  let sheet = null;
  const another = h('button', { cls: 'btn', type: 'button', onclick: () => (sheet.close(), openConnectAgent()) }, 'Connect another');
  sheet = listSheet('Agents', (redraw) => {
    const agents = state.status.agents || [];
    return [h('div', { id: 'connected-agents' }, agents.length ? h('ul', { cls: 'list' }, agents.map((a) => agentRow(a, redraw))) : h('div', { cls: 'empty empty-small' }, 'No agent has signed in yet.'))];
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
