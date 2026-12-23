// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
//
// Here: the health context every agent gets at the start of a session (src/context.js), and
// the key a hook or plugin fetches it with (integrations/).

const INTEGRATIONS = 'https://github.com/LaurensKersbergen/hale/tree/main/integrations';
// What a key for an agent reads unless the person says otherwise: everything but meals, the
// cycle and pregnancy, as on the approval screen (DEFAULT_AREAS in src/permissions.js).
const DEFAULT_AREAS = ['briefing', 'profile', 'sleep', 'workouts', 'readings', 'sources'];

// A word for a POSIX shell: as it is when it is plain, otherwise in single quotes.
const shell = (word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`);

export default function contextCli(h) {
  const option = (name) => [...h.flags].find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;

  return {
    usage: `  context                     print the health context your agents get at the start of a
                              session: today's focus, your profile, how fresh the data is
  context-key [name]          create a key for an agent's hook or plugin, and print OLNA_URL
                              and OLNA_KEY to set where it runs. It reads everything but meals,
                              the cycle and pregnancy; --areas=briefing,profile for the context
                              only`,
    commands: {
      async context() {
        const c = await h.api('/api/context?format=json');
        console.log(h.asJson ? JSON.stringify(c) : c.text);
      },

      async 'context-key'() {
        const name = h.rest.join(' ').trim() || 'Agent hook';
        const asked = option('areas');
        const areas = asked == null ? DEFAULT_AREAS : asked === 'all' ? 'all' : asked.split(',');
        const t = await h.api('/api/tokens', { method: 'POST', body: { name, scope: 'read', areas } });
        const s = await h.api('/api/status');
        const env = { OLNA_URL: s.base_url, OLNA_KEY: t.token };
        if (h.asJson) return console.log(JSON.stringify({ id: t.id, name: t.name, areas: t.areas ?? null, ...env }));
        const reads = t.areas ? t.areas.join(', ') : 'everything';
        console.log(`Key ${t.id} for ${t.name}. It can only read: ${reads}. It is shown once.\n`);
        console.log('Set these where your agent runs, for example in ~/.zshrc or ~/.bashrc, or give them');
        console.log("to the app's own settings when it asks (the Claude Code plugin and the Gemini CLI extension do):\n");
        console.log(`  export OLNA_URL=${shell(env.OLNA_URL)}`);
        console.log(`  export OLNA_KEY=${shell(env.OLNA_KEY)}\n`);
        console.log(`Then add Olna to your app: ${INTEGRATIONS}`);
        console.log(`Check it with "node hale context". Change what it reads with "node hale allow ${t.id} <areas>", end it with "node hale revoke ${t.id}".`);
        if (s.reach !== 'public') console.log('\nThis server is not on a public HTTPS address yet, so only agents on this computer or your network reach it.');
      },
    },
  };
}
