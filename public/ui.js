// The parts every screen is built from: elements, icons, dialogs, toasts, the command menu and
// the keyboard shortcuts. Nothing here knows about health data or the server.

const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'circle', 'polyline', 'line', 'text', 'rect', 'g', 'defs', 'clipPath', 'linearGradient', 'stop']);

// Builds DOM nodes without ever parsing strings as HTML.
export function h(tag, props, ...children) {
  const el = SVG_TAGS.has(tag) ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k === 'cls' ? 'class' : k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) el.append(c);
  return el;
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// How long a dialog or toast takes to leave: --move-leave in brand.css.
const LEAVE_MS = 180;

// ------------------------------------------------------------------ icons

// Drawn for this page on a 20 by 20 grid, 1.5 stroke, in the text colour.
const ICONS = {
  today: [['circle', { cx: 10, cy: 10, r: 3.25 }], ['path', { d: 'M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4' }]],
  data: [['path', { d: 'M3 16.5h14M4 12.5l3.5-4 3 2.5L15.5 5' }]],
  sources: [['rect', { x: 6, y: 6, width: 8, height: 8, rx: 2.25 }], ['path', { d: 'M7.5 6V3.5h5V6M7.5 14v2.5h5V14' }]],
  connections: [['circle', { cx: 5.5, cy: 14.5, r: 2.5 }], ['circle', { cx: 14.5, cy: 5.5, r: 2.5 }], ['path', { d: 'M7.3 12.7l5.4-5.4' }]],
  settings: [['path', { d: 'M3 6h6.5M14.5 6H17M3 14h2.5M10.5 14H17' }], ['circle', { cx: 12, cy: 6, r: 2.25 }], ['circle', { cx: 8, cy: 14, r: 2.25 }]],
  search: [['circle', { cx: 9, cy: 9, r: 5.25 }], ['path', { d: 'M13 13l4 4' }]],
  chevron: [['path', { d: 'M8 5l5 5-5 5' }]],
  arrow: [['path', { d: 'M4 10h12M11 5l5 5-5 5' }]],
  back: [['path', { d: 'M12 5l-5 5 5 5' }]],
  check: [['path', { d: 'M4.5 10.5l3.5 3.5 7.5-8' }]],
  close: [['path', { d: 'M5.5 5.5l9 9M14.5 5.5l-9 9' }]],
  copy: [['rect', { x: 7.5, y: 7.5, width: 9, height: 9, rx: 2 }], ['path', { d: 'M4 12.5v-7A1.5 1.5 0 0 1 5.5 4h7' }]],
  band: [['rect', { x: 6.5, y: 2.5, width: 7, height: 15, rx: 3.5 }], ['path', { d: 'M9 8.5v3M11 8.5v3' }]],
  ring: [['circle', { cx: 10, cy: 11, r: 6 }], ['circle', { cx: 10, cy: 11, r: 3.75 }]],
  scale: [['rect', { x: 3, y: 3, width: 14, height: 14, rx: 3.5 }], ['path', { d: 'M6.5 8.5a5 5 0 0 1 7 0M10 9.5l1.25-2.25' }]],
  headphones: [['path', { d: 'M3.5 13v-2.5a6.5 6.5 0 0 1 13 0V13' }], ['rect', { x: 3.5, y: 11.5, width: 3, height: 5, rx: 1.5 }], ['rect', { x: 13.5, y: 11.5, width: 3, height: 5, rx: 1.5 }]],
  phone: [['rect', { x: 6, y: 2.5, width: 8, height: 15, rx: 2.25 }], ['path', { d: 'M9 14.5h2' }]],
  agent: [['path', { d: 'M10 3l1.7 4.3L16 9l-4.3 1.7L10 15l-1.7-4.3L4 9l4.3-1.7z' }], ['path', { d: 'M15.5 14v3M14 15.5h3' }]],
  pulse: [['path', { d: 'M2.5 10.5H6l2-5.5 3.5 10 2-4.5h4' }]],
  activity: [['path', { d: 'M7.5 5.5h9M7.5 10h9M7.5 14.5h9M3.5 5.5h.01M3.5 10h.01M3.5 14.5h.01' }]],
  chat: [['path', { d: 'M5.5 4h9A2.5 2.5 0 0 1 17 6.5v5a2.5 2.5 0 0 1-2.5 2.5H9.5L6 17v-3h-.5A2.5 2.5 0 0 1 3 11.5v-5A2.5 2.5 0 0 1 5.5 4z' }]],
  terminal: [['rect', { x: 2.5, y: 4, width: 15, height: 12, rx: 2.5 }], ['path', { d: 'M6 8l2.25 2L6 12M10.5 12.25H14' }]],
  key: [['circle', { cx: 6.5, cy: 13.5, r: 3 }], ['path', { d: 'M8.7 11.3L16 4M13 7l2 2' }]],
  keyboard: [['rect', { x: 2.5, y: 5.5, width: 15, height: 9, rx: 2 }], ['path', { d: 'M5.6 8.5h.01M8.5 8.5h.01M11.5 8.5h.01M14.4 8.5h.01M6.5 11.5h7' }]],
  download: [['path', { d: 'M10 3.5v9M6.5 9l3.5 3.5L13.5 9M4 16.5h12' }]],
  warn: [['path', { d: 'M10 3.5l7 12.5H3zM10 8.5v3.5M10 14.2h.01' }]],
  person: [['circle', { cx: 10, cy: 7, r: 3 }], ['path', { d: 'M4 16.5c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5' }]],
  people: [['circle', { cx: 7.5, cy: 7.5, r: 2.75 }], ['path', { d: 'M2.5 16c.6-2.6 2.5-4 5-4s4.4 1.4 5 4M13 5a2.75 2.75 0 0 1 0 5.2M15 12.4c1.3.6 2.2 1.8 2.5 3.6' }]],
  server: [['rect', { x: 3, y: 3.5, width: 14, height: 5.5, rx: 1.75 }], ['rect', { x: 3, y: 11, width: 14, height: 5.5, rx: 1.75 }], ['path', { d: 'M6 6.25h.01M6 13.75h.01' }]],
  out: [['path', { d: 'M8 3.5H5A1.5 1.5 0 0 0 3.5 5v10A1.5 1.5 0 0 0 5 16.5h3M12.5 6.5L16 10l-3.5 3.5M16 10H8' }]],
  target: [['circle', { cx: 10, cy: 10, r: 7 }], ['circle', { cx: 10, cy: 10, r: 3 }]],
  database: [['path', { d: 'M4 5.5c0-1.4 2.7-2.5 6-2.5s6 1.1 6 2.5v9c0 1.4-2.7 2.5-6 2.5s-6-1.1-6-2.5zM4 5.5C4 6.9 6.7 8 10 8s6-1.1 6-2.5M4 10c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5' }]],
};

export function icon(name, size = 16) {
  return h('svg', { cls: 'icon', viewBox: '0 0 20 20', width: size, height: size, 'aria-hidden': 'true' }, (ICONS[name] || []).map(([tag, attrs]) => h(tag, attrs)));
}

// Still going: eight spokes that light up one after the other, turning in steps. It stands
// before the words that say what is waited for, so those need no dots.
export function spinner(size = 14) {
  return h('svg', { cls: 'spinner', viewBox: '0 0 20 20', width: size, height: size, 'aria-hidden': 'true' },
    Array.from({ length: 8 }, (_, i) => h('line', { x1: 10, y1: 2.5, x2: 10, y2: 6, transform: `rotate(${i * 45} 10 10)`, opacity: (0.2 + (0.8 * i) / 7).toFixed(2) })));
}

// Keys as people see them on their own keyboard.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
export const MOD = isMac ? '⌘' : 'Ctrl';
export const kbd = (...keys) => h('span', { cls: 'keys' }, keys.map((k) => h('kbd', { cls: 'kbd' }, k)));

// ---------------------------------------------------------------- buttons

// A button that takes time shows it inside itself and cannot be pressed twice.
export async function busy(button, work) {
  if (button.getAttribute('aria-busy') === 'true') return undefined;
  const was = button.disabled;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await work();
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = was;
  }
}

// Two states that take each other's place (.swap): the button they are in gets .is-done.
const swap = (cls, from, to) => h('span', { cls: `swap ${cls}` }, h('span', { cls: 'swap-from' }, from), h('span', { cls: 'swap-to', 'aria-hidden': 'true' }, to));

// Copies and says so in place. A screen reader hears it from the status at the end.
export function copyButton(value, { label = 'Copy', cls = 'btn btn-small' } = {}) {
  const text = swap('copy-word', label, 'Copied');
  const btn = h('button', { cls: `${cls} copy`, type: 'button' }, swap('copy-mark', icon('copy', 14), icon('check', 14)), text, h('span', { cls: 'visually-hidden', role: 'status' }));
  let timer = null;
  btn.addEventListener('click', async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(typeof value === 'function' ? value() : value);
      text.firstChild.textContent = label;
      btn.classList.add('is-done');
      btn.lastChild.textContent = 'Copied';
    } catch {
      text.firstChild.textContent = 'Select and copy';
    }
    timer = setTimeout(() => {
      text.firstChild.textContent = label;
      btn.classList.remove('is-done');
      btn.lastChild.textContent = '';
    }, 1800);
  });
  return btn;
}

// The mark under the chosen part of a .segmented slides over from the part chosen before, also
// when the page was built again in between. Called after every change and every render; a group
// that is no longer on the page is forgotten, so coming back to it moves nothing.
const SLIDE = { duration: 320, easing: 'cubic-bezier(0.16, 1, 0.3, 1)', pseudoElement: '::before' };
let marks = new Map();
export function slideMarks(still = false) {
  const now = new Map();
  for (const group of document.querySelectorAll('.segmented')) {
    const on = group.querySelector('[aria-pressed="true"], [aria-current="page"]');
    if (!on) continue;
    const name = group.getAttribute('aria-label');
    const from = marks.get(name);
    const to = { x: on.offsetLeft, w: on.offsetWidth };
    now.set(name, to);
    if (still || !from || !to.w || from.x === to.x || reducedMotion()) continue;
    on.animate([{ transform: `translateX(${from.x - to.x}px) scaleX(${from.w / to.w})` }, { transform: 'none' }], SLIDE);
  }
  marks = now;
}

export function copyField(label, value, { secret = false } = {}) {
  return h('div', { cls: 'field' }, h('div', { cls: 'field-label' }, label), h('div', { cls: 'field-box' }, h('code', { cls: secret ? 'is-secret' : '', tabindex: '0' }, value), copyButton(value)));
}

// A text field under its visible label. The error line, when given, belongs to the field.
export function textField(label, input, error) {
  if (error) {
    error.id = `${input.id}-error`;
    input.setAttribute('aria-describedby', error.id);
  }
  return h('div', { cls: 'field' }, h('label', { cls: 'field-label', for: input.id }, label), input, error);
}

// Grey bars where rows will be, so the page keeps its shape while it loads.
export function skeleton(rows = 3) {
  return h('div', { cls: 'skeleton', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: rows }, () => h('div', { cls: 'skeleton-row' }, h('span', {}), h('span', {}))));
}

// ---------------------------------------------------------------- dialogs

// One dialog for everything that opens over the page. It is the platform's own <dialog>:
// focus stays inside, Escape closes, and the page behind does not scroll.
//   kind     'sheet' (default: centred on a wide screen, from the bottom on a phone),
//            'alert' (a question that needs an answer) or 'command'
//   actions  the buttons that decide; they stay in view while the text scrolls
//   focus    the element that gets focus; otherwise the first control
export function openDialog(title, body, { onClose, actions, kind = 'sheet', focus, hideTitle = false } = {}) {
  // A dialog that is still leaving makes room at once.
  document.querySelectorAll('dialog[data-closing]').forEach((d) => d.remove());
  const dialog = h('dialog', { cls: `dialog is-${kind}`, 'aria-label': title, role: kind === 'alert' ? 'alertdialog' : null });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    dialog.setAttribute('data-closing', '');
    const finish = () => {
      // Toasts shown over this dialog go back to the page with it.
      const toasts = dialog.querySelector('#toasts');
      if (toasts) document.body.append(toasts);
      if (dialog.open) dialog.close();
      dialog.remove();
      onClose?.();
    };
    // The command menu is a key press away all day: it goes as it came, at once.
    if (reducedMotion() || kind === 'command') finish();
    else setTimeout(finish, LEAVE_MS);
  };
  const heading = h('h2', { cls: hideTitle ? 'visually-hidden' : '', tabindex: '-1' }, title);
  const shut = kind !== 'alert' && h('button', { cls: 'icon-btn dialog-close', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close'));
  dialog.append(
    kind === 'command' ? heading : h('div', { cls: 'dialog-head' }, heading, shut),
    h('div', { cls: 'dialog-body' }, body),
    ...(actions ? [h('div', { cls: 'dialog-foot' }, actions)] : []),
  );
  // A press on the dimmed page behind closes, except for a question that needs an answer.
  dialog.addEventListener('click', (e) => kind !== 'alert' && e.target === dialog && close());
  dialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  if (focus) focus.setAttribute('autofocus', '');
  document.body.append(dialog);
  dialog.showModal();
  // Another page in the same sheet, instead of a sheet on top of a sheet. back: what the arrow
  // before the title does; without it this is the first page. from: the side it comes from.
  // focus: a selector for what takes the focus, such as the row the person came from.
  // picture: what the page is about, drawn. The title then stands under it, in the middle.
  const show = (name, content, { actions: foot = [], back, from = 'next', focus: at, picture } = {}) => {
    const before = dialog.offsetHeight;
    dialog.setAttribute('aria-label', name);
    heading.textContent = name;
    const arrow = back && h('button', { cls: 'icon-btn dialog-back', type: 'button', 'aria-label': 'Back', onclick: back }, icon('back'));
    dialog.querySelector('.dialog-head').replaceChildren(...[arrow, !picture && heading, shut].filter(Boolean));
    dialog.querySelector('.dialog-body').replaceWith(h('div', { cls: `dialog-body is-from-${from}${picture ? ' is-pictured' : ''}` }, picture && [h('div', { cls: 'sheet-picture' }, picture), heading], content));
    dialog.querySelector('.dialog-foot')?.remove();
    if (foot.length) dialog.append(h('div', { cls: 'dialog-foot' }, foot));
    ((at && dialog.querySelector(at)) || heading).focus();
    // The sheet grows or shrinks to the new page instead of jumping to it.
    const after = dialog.offsetHeight;
    if (before !== after && !reducedMotion()) dialog.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  };
  return { close, el: dialog, show };
}

// A question before something that cannot be taken back, or that changes a lot.
//   choices  [{ label, value, danger }], in reading order; Cancel is added before them
// Resolves with the value of the chosen button, or null when the person cancels.
export function ask({ title, body, choices, cancel: withCancel = true }) {
  return new Promise((resolve) => {
    let answer = null;
    let dialog = null;
    const pick = (value) => {
      answer = value;
      dialog.close();
    };
    const cancel = h('button', { cls: 'btn', type: 'button', onclick: () => pick(null) }, 'Cancel');
    const buttons = choices.map((c) => h('button', { cls: `btn ${c.danger ? 'btn-danger' : c.quiet ? '' : 'btn-primary'}`, type: 'button', onclick: () => pick(c.value) }, c.label));
    const text = typeof body === 'string' ? h('p', {}, body) : body;
    const dangerous = choices.some((c) => c.danger);
    // Enter never removes anything by accident: a dangerous question starts on its title.
    dialog = openDialog(title, text, { kind: 'alert', actions: [withCancel && cancel, ...buttons].filter(Boolean), onClose: () => resolve(answer), focus: dangerous ? null : buttons[buttons.length - 1] });
    if (dangerous) dialog.el.querySelector('h2').focus();
  });
}
export const confirmAction = async ({ title, body, action, danger = false }) => (await ask({ title, body, choices: [{ label: action, value: true, danger }] })) === true;

// Tells one thing that has to be read, with one button.
export const tell = (title, body) => ask({ title, body, cancel: false, choices: [{ label: 'Done', value: true }] });

// ----------------------------------------------------------------- toasts

const TOAST_MS = 4000;
// A short line about what just happened. With `undo`, the person can take it back for a while.
// An error stays until it is dismissed.
export function toast(text, { undo, error = false } = {}) {
  const region = document.getElementById('toasts');
  if (!region) return;
  // An open dialog makes the rest of the page unreachable, so the toast goes inside it.
  const over = [...document.querySelectorAll('dialog[open]:not([data-closing])')].pop() || document.body;
  if (region.parentNode !== over) over.append(region);
  while (region.children.length >= 3) region.firstChild.remove();
  let timer = null;
  const leave = () => {
    clearTimeout(timer);
    el.setAttribute('data-closing', '');
    setTimeout(() => el.remove(), reducedMotion() ? 0 : LEAVE_MS);
  };
  const el = h('div', { cls: `toast${error ? ' is-error' : ''}`, role: error ? 'alert' : 'status' },
    h('span', { cls: 'toast-mark' }, icon(error ? 'warn' : 'check', 14)),
    h('span', { cls: 'toast-text' }, text),
    undo && h('button', { cls: 'btn btn-small btn-quiet', type: 'button', onclick: () => (leave(), undo()) }, 'Undo'),
    (error || undo) && h('button', { cls: 'icon-btn icon-btn-small', type: 'button', 'aria-label': 'Dismiss', onclick: leave }, icon('close', 14)),
  );
  const wait = () => {
    clearTimeout(timer);
    if (!error) timer = setTimeout(leave, undo ? TOAST_MS * 2 : TOAST_MS);
  };
  // Reading or reaching for the button holds it in place.
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', wait);
  el.addEventListener('focusin', () => clearTimeout(timer));
  el.addEventListener('focusout', wait);
  region.append(el);
  wait();
}

// ----------------------------------------------------------- command menu

// items: [{ group, label, icon, keys, words, run }]. Typing narrows the list, the arrow keys
// move through it, Enter runs the marked one.
export function openCommandMenu(items) {
  const input = h('input', { cls: 'command-input', type: 'text', placeholder: 'Go to or do…', 'aria-label': 'Command', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'command-list', 'aria-autocomplete': 'list', autocomplete: 'off', spellcheck: 'false' });
  const list = h('ul', { cls: 'command-list', id: 'command-list', role: 'listbox', 'aria-label': 'Commands' });
  let shown = [];
  let at = 0;
  let dialog = null;
  const run = (item) => {
    dialog.close();
    item.run();
  };
  const mark = () => {
    [...list.querySelectorAll('[role=option]')].forEach((el, i) => {
      el.setAttribute('aria-selected', String(i === at));
      if (i === at) {
        input.setAttribute('aria-activedescendant', el.id);
        el.scrollIntoView({ block: 'nearest' });
      }
    });
  };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((item) => words.every((w) => `${item.label} ${item.group} ${item.words || ''}`.toLowerCase().includes(w)));
    at = 0;
    const rows = [];
    let group = null;
    shown.forEach((item, i) => {
      if (item.group !== group) rows.push(h('li', { cls: 'command-group', role: 'presentation' }, (group = item.group)));
      const el = h('li', { cls: 'command-item', role: 'option', id: `command-${i}`, 'aria-selected': 'false' }, item.icon && icon(item.icon), h('span', {}, item.label), item.keys && kbd(...item.keys));
      el.addEventListener('click', () => run(item));
      el.addEventListener('pointermove', () => at !== i && ((at = i), mark()));
      rows.push(el);
    });
    if (!shown.length) {
      input.removeAttribute('aria-activedescendant');
      rows.push(h('li', { cls: 'command-empty', role: 'presentation' }, 'No results'));
    }
    list.replaceChildren(...rows);
    mark();
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (shown.length) at = (at + (e.key === 'ArrowDown' ? 1 : shown.length - 1)) % shown.length;
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (shown[at]) run(shown[at]);
    }
  });
  dialog = openDialog('Command menu', [input, list], { kind: 'command', hideTitle: true, focus: input });
  draw();
  return dialog;
}

// -------------------------------------------------------------- shortcuts

const SHORTCUTS_OFF = 'hale-shortcuts-off';
export const singleKeysOn = () => localStorage.getItem(SHORTCUTS_OFF) !== '1';
export const setSingleKeys = (on) => (on ? localStorage.removeItem(SHORTCUTS_OFF) : localStorage.setItem(SHORTCUTS_OFF, '1'));

// Keys that work anywhere on the page. Keys with one letter can be turned off, and none of
// them act while someone types or while a dialog is open.
//   menu   opens the command menu (Cmd or Ctrl with K)
//   help   shows the list of shortcuts (?)
//   go     { t: fn, d: fn, ... } after G
//   ready  false while there is no page to act on (signed out, a flow)
export function installShortcuts({ menu, help, go, ready }) {
  let waiting = null;
  document.addEventListener('keydown', (e) => {
    if (!ready()) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const open = document.querySelector('dialog.is-command[open]');
      if (open) open.dispatchEvent(new Event('cancel', { cancelable: true }));
      else if (!document.querySelector('dialog[open]')) menu();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || !singleKeysOn()) return;
    const el = e.target;
    if (el instanceof Element && (el.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]'))) return;
    if (waiting) {
      clearTimeout(waiting);
      waiting = null;
      const to = go[e.key.toLowerCase()];
      if (to) {
        e.preventDefault();
        to();
      }
      return;
    }
    if (e.key === '?') {
      e.preventDefault();
      help();
    } else if (e.key.toLowerCase() === 'g' && !e.shiftKey) {
      waiting = setTimeout(() => (waiting = null), 1500);
    }
  });
}
