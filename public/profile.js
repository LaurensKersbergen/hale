// Settings › Profile: what the person writes about themselves for every agent they connect,
// and what their agents saved for them (memory.js on the server). One field per section; each
// saves by itself when the person leaves it. The text is set as text, never as HTML, here and
// everywhere else it is shown: what an agent saved is someone else's words.
import { api, lazy, savedMark, flash, dateText, dayText, num, rowName, rowSub } from './core.js';
import { h, busy, toast, confirmAction } from './ui.js';

// The count shows once a section is this close to its limit, so it does not distract before.
const COUNT_FROM = 0.8;

function sectionField(key, section, limits, onSaved) {
  const id = `profile-${key}`;
  const saved = savedMark();
  // When an agent wrote the text, the person sees which one; they can undo it in Activity.
  const by = section.by && section.by.kind !== 'owner' ? ` Last changed by ${section.by.name}${section.updated ? ` on ${dateText(section.updated)}` : ''}.` : '';
  const hint = h('p', { cls: 'hint', id: `${id}-hint` }, section.hint + by);
  const error = h('p', { cls: 'error', id: `${id}-error`, role: 'alert' });
  const input = h('textarea', { id, name: key, rows: 4, maxlength: limits.section, spellcheck: 'true', 'aria-describedby': `${id}-hint ${id}-error` });
  input.value = section.text;
  const count = () => {
    const n = input.value.length;
    hint.textContent = n >= limits.section * COUNT_FROM ? `${section.hint} ${num(n)} of ${num(limits.section)} characters.` : section.hint + by;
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

// Who saved a memory, in a few words.
const savedBy = (by) => (by.kind === 'owner' ? 'saved by you' : `saved by ${by.name}`);

// One memory with the button that fits: Forget for what counts, Restore and Delete for what
// was forgotten. Forgetting can be taken back for 30 days; Delete cannot.
function memoryRow(m, sections, redraw) {
  const where = m.kind === 'fact' ? `Fact · ${sections[m.section]?.title ?? m.section}` : 'Note';
  const standing = m.forgotten_at != null ? `forgotten, removed ${dayText(new Date(m.removed_after * 1000).toISOString().slice(0, 10))}` : m.replaced_by != null ? 'replaced by a newer one' : null;
  const act = (label, name, run, cls = 'btn btn-small') => {
    const button = h('button', { cls, type: 'button', 'aria-label': `${name}: ${m.text.slice(0, 60)}` }, label);
    button.addEventListener('click', () => busy(button, async () => {
      try {
        await run();
        await redraw();
      } catch (err) {
        toast(err.message, { error: true });
      }
    }));
    return button;
  };
  const forget = act('Forget', 'Forget', async () => {
    const done = await api(`/api/memories/${m.id}`, { method: 'DELETE' });
    toast(done.counts_again ? 'Forgotten. The one it replaced counts again.' : 'Forgotten', { undo: async () => { await api(`/api/memories/${m.id}/restore`, { method: 'POST', body: {} }); await redraw(); } });
  });
  const restore = act('Restore', 'Restore', () => api(`/api/memories/${m.id}/restore`, { method: 'POST', body: {} }));
  const remove = act('Delete', 'Delete for good', async () => {
    if (!(await confirmAction({ title: 'Delete this memory for good?', body: 'It is removed at once, and cannot be brought back.', action: 'Delete', danger: true }))) return;
    await api(`/api/memories/${m.id}?permanently=1`, { method: 'DELETE' });
  }, 'btn btn-small btn-quiet-danger');
  return h('li', { cls: 'row' },
    h('div', { cls: 'row-main' },
      rowName(m.text),
      rowSub([where, savedBy(m.by), dayText(m.day), standing].filter(Boolean).join(' · ')),
    ),
    ...(m.forgotten_at != null ? [restore, remove] : [forget]),
  );
}

// What the person's agents saved: facts that fill in the profile, and dated notes. The newest
// first, and what was forgotten below, until it is removed.
function memoryPart(sections) {
  const box = h('div', { cls: 'stack' });
  const load = () => {
    box.replaceChildren(lazy(
      () => api('/api/memories?forgotten=1&history=1'),
      ({ memories, limits }) => {
        const kept = memories.filter((m) => m.forgotten_at == null);
        const gone = memories.filter((m) => m.forgotten_at != null);
        const redraw = async () => load();
        if (memories.length === 0) return h('div', { cls: 'empty empty-small' }, 'Nothing saved yet. An agent you allow to remember saves what you tell it here, with its name.');
        return h('div', { cls: 'stack' },
          kept.length ? h('ul', { cls: 'list', id: 'memories' }, kept.map((m) => memoryRow(m, sections, redraw))) : h('div', { cls: 'empty empty-small' }, 'Everything saved was forgotten.'),
          gone.length > 0 && h('details', { cls: 'more' },
            h('summary', {}, `Forgotten (${num(gone.length)})`),
            h('div', { cls: 'more-body' },
              h('p', { cls: 'hint' }, `Agents no longer see these. Each is removed for good ${limits.forget_days} days after it was forgotten.`),
              h('ul', { cls: 'list', id: 'memories-forgotten' }, gone.map((m) => memoryRow(m, sections, redraw))),
            ),
          ),
        );
      },
      3,
    ));
  };
  load();
  return box;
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
        return h('div', { cls: 'stack' },
          Object.entries(p.sections).map(([key, section]) => sectionField(key, section, p.limits, showUpdated)),
          updated,
          h('section', { cls: 'stack', 'aria-labelledby': 'memories-head' },
            h('h3', { cls: 'eyebrow', id: 'memories-head' }, 'What your agents saved'),
            h('p', { cls: 'caption' }, 'Facts an agent saved fill in your profile; notes are about a day. Every agent you allow to read your profile sees these. Forget what is wrong or that you do not want shared.'),
            memoryPart(p.sections),
          ),
        );
      },
      5,
    ),
  ];
}
