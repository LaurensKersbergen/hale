// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
export default function commands(h) {
  const flag = (name) => [...h.flags].find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3);

  return {
    usage: `  raw                         what the archive of raw payloads holds
  replay [provider] [--since=YYYY-MM-DD] [--until=YYYY-MM-DD] --yes
                              read the stored payloads again, oldest first, without sending anything`,
    commands: {
      async raw() {
        const r = await h.api('/api/raw');
        if (h.asJson) return console.log(JSON.stringify(r));
        if (!r.count) return console.log('No raw payloads are stored.');
        const span = (x) => `${h.ago(x.oldest)} to ${h.ago(x.newest)}`;
        console.log(h.table([['Payloads', `${h.num(r.count)}, ${h.size(r.bytes)} stored (${h.size(r.original_bytes)} unpacked), ${span(r)}`]]));
        for (const p of r.providers) console.log(`  ${p.provider}: ${h.plural(p.count, 'payload')}, ${h.size(p.bytes)}, ${span(p)}`);
      },

      async replay() {
        const provider = h.rest[0];
        if (!h.flags.has('--yes')) {
          h.fail('This reads every stored payload again and may change the readings built from them. To go ahead: node hale replay [provider] [--since=YYYY-MM-DD] --yes');
        }
        const r = await h.api('/api/replay', { method: 'POST', body: { provider, since: flag('since'), until: flag('until') } });
        if (h.asJson) return console.log(JSON.stringify(r));
        const counts = Object.entries(r.received).map(([kind, n]) => `${h.num(n)} ${kind}`).join(', ');
        console.log(`Replayed ${h.plural(r.ran, 'payload')}${r.failed ? `, ${h.num(r.failed)} failed` : ''}${counts ? `: ${counts}` : ''}.`);
        if (r.skipped) console.log(`${h.plural(r.skipped.count, 'record')} between ${r.skipped.from} and ${r.skipped.to} not stored again: retention removed the detail of those day values, and they stay as they are.`);
        for (const e of r.errors) console.log(`  payload ${e.id}: ${e.error}`);
      },
    },
  };
}
