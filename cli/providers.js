// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
//
// Here: the accounts Hale fetches from itself. "fitbit" is the Google Health connection,
// because that is where Fitbit data lives now.
const ROUTE = '/api/providers/google-health';

export default function commands(h) {
  const { api, fail, table, num, ago, asJson, rest } = h;

  // Only one provider exists, so naming it is a check that the user means this one.
  const fitbit = (verb) => {
    if (!/^(fitbit|google-health|google)$/i.test(rest[0] || '')) fail(`Which provider? Hale knows one: node hale ${verb} fitbit`);
  };

  return {
    usage: [
      '  connect fitbit              connect a Fitbit through your Google account (docs/fitbit.md)',
      '  fetch fitbit                fetch from Fitbit now, without waiting for the hourly run',
      '  providers                   the connected accounts: last fetch, last error, quiet or not',
      '  disconnect fitbit           withdraw the access at Google and forget the account',
    ].join('\n'),
    commands: {
      async connect() {
        fitbit('connect');
        const c = await api(`${ROUTE}/connect`, { method: 'POST' });
        if (asJson) return console.log(JSON.stringify(c));
        // The sign-in at Google has to start in the browser where you are signed in to Hale:
        // only that browser may finish it. So this prints a link to Hale, not to Google.
        console.log(`Open this address in the browser where you are signed in to Hale. It takes you to Google;\nsign in there with the Google account your Fitbit uses:\n\n  ${c.start}\n`);
        console.log(`Google sends you back to ${c.redirect_uri},\nwhich must be listed as a redirect URI of your OAuth client.`);
      },

      async fetch() {
        fitbit('fetch');
        const r = await api(`${ROUTE}/sync`, { method: 'POST' });
        if (asJson) return console.log(JSON.stringify(r));
        const parts = Object.entries(r.received || {}).map(([kind, n]) => `${num(n)} ${kind}`);
        console.log(parts.length ? `Fetched ${parts.join(', ')}.` : 'Fetched. Nothing new.');
      },

      async providers() {
        const { providers } = await api('/api/providers');
        if (asJson) return console.log(JSON.stringify(providers));
        if (providers.length === 0) return console.log('No provider is connected. To connect a Fitbit: node hale connect fitbit');
        for (const p of providers) {
          console.log(table([
            ['Provider', `${p.name}${p.account ? ` (${p.account})` : ''}`],
            ['Status', p.status === 'active' ? 'connected' : `needs a new sign-in: node hale connect ${p.name.toLowerCase()}`],
            ['Last fetch', ago(p.last_synced)],
            ['Last error', p.last_error || 'none'],
            ['Quiet', p.quiet ? 'yes, nothing fetched in the last 48 hours' : 'no'],
          ]));
        }
      },

      async disconnect() {
        fitbit('disconnect');
        const r = await api(ROUTE, { method: 'DELETE' });
        if (asJson) return console.log(JSON.stringify(r));
        console.log(r.revoked ? 'Disconnected. Google has withdrawn the access; the data already fetched stays.' : 'Disconnected here; the data already fetched stays. Google did not confirm, so remove Hale under "Third-party apps" in your Google account as well.');
      },
    },
  };
}
