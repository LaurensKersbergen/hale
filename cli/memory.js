// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
//
// Here: the memory (src/memory.js). What the person's agents saved about them, who saved it,
// and taking it back.

const when = (epoch) => new Date(epoch * 1000).toISOString().slice(0, 16).replace('T', ' ');
const who = (by) => (by.kind === 'owner' ? 'you' : `${by.id ?? ''} ${by.name}`.trim());

function line(m) {
  const where = m.kind === 'fact' ? `fact ${m.section}` : 'note';
  const flags = [m.replaces != null ? `replaces #${m.replaces}` : null, m.replaced_by != null ? `replaced by #${m.replaced_by}` : null, m.forgotten_at != null ? `forgotten, removed after ${when(m.removed_after).slice(0, 10)}` : null].filter(Boolean);
  return `  #${String(m.id).padEnd(5)} ${m.day}  ${where.padEnd(17)} ${who(m.by).slice(0, 18).padEnd(18)}  ${m.text}${flags.length ? `  (${flags.join(', ')})` : ''}`;
}

export default function memoryCli(h) {
  const id = (value, usage) => {
    const n = /^#?(\d{1,12})$/.exec(String(value ?? ''))?.[1];
    if (!n) h.fail(usage);
    return Number(n);
  };

  return {
    usage: `  memories [words] [--all]    what you and your agents saved: facts and notes, with who saved
                              each and when; with words, the best matches. --all also shows
                              what was replaced or forgotten
  forget <id> [--now]         forget a memory (#id from "memories"); it can be brought back
                              for 30 days. --now removes it for good at once
  restore <id>                bring a forgotten memory back
  undo <activity id>          undo a change an agent made: the id from "activity"`,
    commands: {
      async memories() {
        const words = h.rest.join(' ').trim();
        const all = h.flags.has('--all');
        const q = new URLSearchParams({ limit: '50', ...(words ? { q: words } : {}), ...(all ? { history: '1', forgotten: '1' } : {}) });
        const { memories } = await h.api(`/api/memories?${q}`);
        if (h.asJson) return console.log(JSON.stringify(memories));
        if (memories.length === 0) return console.log(words ? `Nothing saved matches "${words}".` : 'Nothing is saved yet. Agents you allow to remember save what you tell them; you can too, with POST /api/memories.');
        for (const m of memories) console.log(line(m));
        console.log(`\nForget one with "node hale forget <id>". What an agent changed can be undone with "node hale undo <id>" (ids from "node hale activity").`);
      },

      // "forget fitbit" forgets a provider (read.js); "forget 12" or "forget #12" a memory.
      async forget() {
        if (h.earlier?.forget && h.rest[0] != null && !/^#?\d+$/.test(h.rest[0])) return h.earlier.forget();
        const n = id(h.rest[0], 'Usage: node hale forget <id> [--now] for a memory: the id is the number after # in "node hale memories".\nOr node hale forget <provider> [source id] --yes for what a provider delivered.');
        if (h.flags.has('--now')) {
          const done = await h.api(`/api/memories/${n}?permanently=1`, { method: 'DELETE' });
          return console.log(h.asJson ? JSON.stringify(done) : `Removed #${n} for good.`);
        }
        const done = await h.api(`/api/memories/${n}`, { method: 'DELETE' });
        if (h.asJson) return console.log(JSON.stringify(done));
        console.log(`Forgot #${n}. "node hale restore ${n}" brings it back until ${when(done.memory.removed_after).slice(0, 10)}.`);
        if (done.counts_again) console.log(`#${done.counts_again.id}, which it had replaced, counts again: ${done.counts_again.text}`);
      },

      async restore() {
        const n = id(h.rest[0], 'Usage: node hale restore <id>. "node hale memories --all" shows what was forgotten.');
        const done = await h.api(`/api/memories/${n}/restore`, { method: 'POST', body: {} });
        console.log(h.asJson ? JSON.stringify(done) : `Brought back #${n}.`);
      },

      async undo() {
        const n = id(h.rest[0], 'Usage: node hale undo <activity id>. "node hale activity" shows the changes agents made, with their ids.');
        const done = await h.api(`/api/activity/${n}/undo`, { method: 'POST', body: {} });
        console.log(h.asJson ? JSON.stringify(done) : done.done);
      },
    },
  };
}
