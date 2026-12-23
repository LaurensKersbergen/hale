// Settings › Profile: what the person writes about themselves for every agent they connect.
// One field per section; each saves by itself when the person leaves it. The text is set as
// text, never as HTML, here and everywhere else it is shown.
import { api, lazy, savedMark, flash, dateText, num } from './core.js';
import { h } from './ui.js';

// The count shows once a section is this close to its limit, so it does not distract before.
const COUNT_FROM = 0.8;

function sectionField(key, section, limits, onSaved) {
  const id = `profile-${key}`;
  const saved = savedMark();
  const hint = h('p', { cls: 'hint', id: `${id}-hint` }, section.hint);
  const error = h('p', { cls: 'error', id: `${id}-error`, role: 'alert' });
  const input = h('textarea', { id, name: key, rows: 4, maxlength: limits.section, spellcheck: 'true', 'aria-describedby': `${id}-hint ${id}-error` });
  input.value = section.text;
  const count = () => {
    const n = input.value.length;
    hint.textContent = n >= limits.section * COUNT_FROM ? `${section.hint} ${num(n)} of ${num(limits.section)} characters.` : section.hint;
  };
  input.addEventListener('input', count);
  input.addEventListener('change', async () => {
    error.textContent = '';
    try {
      const p = await api('/api/profile', { method: 'PUT', body: { sections: { [key]: input.value } } });
      // The server tidies the text; show what it kept, unless the person typed on meanwhile.
      const kept = p.sections[key].text;
      if (document.activeElement !== input) input.value = kept;
      flash(saved, kept ? 'Saved' : 'Removed');
      onSaved(p);
    } catch (err) {
      // What was typed stays in the field, so nothing is lost; the reason is under it.
      error.textContent = err.message;
    }
    count();
  });
  count();
  return h('div', { cls: 'field' },
    h('div', { cls: 'field-label' }, h('label', { for: id }, section.title), ' ', saved),
    hint,
    input,
    error,
  );
}

export function profilePart() {
  const updated = h('p', { cls: 'caption', 'aria-live': 'polite' });
  const showUpdated = (p) => {
    updated.textContent = p.updated ? `Last changed on ${dateText(p.updated)}.` : '';
  };
  return [
    h('p', { cls: 'caption' }, 'Every agent you connect reads this, with your targets, birth year and maximum heart rate. Leave out anything you do not want an assistant to see.'),
    lazy(
      () => api('/api/profile'),
      (p) => {
        showUpdated(p);
        return h('div', { cls: 'stack' }, Object.entries(p.sections).map(([key, section]) => sectionField(key, section, p.limits, showUpdated)), updated);
      },
      5,
    ),
  ];
}
