// Commands of this part of Hale for "node hale <command>".
// h: { api, download, fail, table, num, plural, ago, size, stamp, asJson, flags, rest, base }
//   api(path, { method, body }) calls the server as the owner and returns the parsed JSON.
// Return the lines for the usage text and the commands by name.
//
// Here: the people on a server that several people use. The holder of the owner key is the
// admin: they see who is there, invite and remove, and make a reset code for someone who
// lost their key. None of these commands shows what a person stores, because the server has
// no way to ask for that.
export default function commands(h) {
  const day = (epoch) => new Date(epoch * 1000).toISOString().slice(0, 10);

  // The one person a name or an id stands for.
  async function pick(wanted) {
    const { users } = await h.api('/api/admin/users');
    const byName = users.filter((u) => u.name.toLowerCase() === wanted.toLowerCase());
    const found = byName.length ? byName : users.filter((u) => String(u.id) === wanted);
    if (found.length === 0) h.fail(`There is nobody called "${wanted}". node hale users lists the people.`);
    if (found.length > 1) h.fail(`More than one person is called "${wanted}". Give the id instead: ${found.map((u) => u.id).join(', ')}.`);
    return found[0];
  }

  return {
    usage: `  users                       who is on this server: name, role, joined, last delivery, size
  invite                      make an invitation code for one person (works once, for 7 days)
  reset-code <name|id> --yes  a one-time code for a member who lost their key; they trade it
                              for a new key on the sign-in page, within 24 hours
  remove-user <name|id> --yes remove a person and everything stored for them`,
    commands: {
      async users() {
        const [{ users }, { invitations }] = await Promise.all([h.api('/api/admin/users'), h.api('/api/admin/invitations')]);
        const open = invitations.filter((i) => !i.used && !i.expired);
        if (h.asJson) return console.log(JSON.stringify({ users, open_invitations: open.length }));
        const width = Math.max(4, ...users.map((u) => u.name.length));
        console.log(`  ${'id'.padStart(3)}   ${'name'.padEnd(width)}   role     joined       last delivery    size`);
        for (const u of users) {
          console.log(`  ${String(u.id).padStart(3)}   ${u.name.padEnd(width)}   ${u.role.padEnd(6)}   ${day(u.created)}   ${h.ago(u.last_delivery).padEnd(14)}   ${h.size(u.bytes)}`);
        }
        if (open.length) console.log(`\n${h.plural(open.length, 'invitation')} not used yet.`);
        for (const u of users) {
          if (u.reset?.state === 'open') console.log(`Reset code for ${u.name}: open, not used yet.`);
          if (u.reset?.state === 'used') console.log(`Reset code for ${u.name}: used on ${day(u.reset.at)}.`);
        }
      },

      async invite() {
        const made = await h.api('/api/admin/invitations', { method: 'POST', body: {} });
        if (h.asJson) return console.log(JSON.stringify(made));
        console.log('Invitation for one person. It works once, for 7 days, and is shown only now.\n');
        console.log(h.table([['Code', made.code], ['Link', made.link]]));
        console.log('\nThey open the link, choose a name and get a key of their own. You will see that they joined, not what they store.');
      },

      // You never get a key of theirs. You get a code; the server makes the new key and
      // shows it to whoever redeems the code.
      async 'reset-code'() {
        const wanted = h.rest.join(' ').trim();
        if (!wanted) h.fail('Usage: node hale reset-code <name|id> --yes\nnode hale users lists the people.');
        const person = await pick(wanted);
        if (person.role === 'admin') h.fail('The admin signs in with the owner key of the server. node hale rotate shows how to replace it.');
        if (!h.flags.has('--yes')) h.fail(`This makes a code that replaces the key of ${person.name} once someone redeems it. Until then nothing changes for them. Whoever redeems it gets their new key, so give it to them and to nobody else. To go ahead: node hale reset-code ${wanted} --yes`);
        const made = await h.api('/api/admin/users/reset', { method: 'POST', body: { id: person.id } });
        if (h.asJson) return console.log(JSON.stringify(made));
        console.log(`Reset code for ${made.name}. It works once, for 24 hours, and is shown only now.\n`);
        console.log(h.table([['Code', made.code]]));
        console.log(`\n${made.name} opens the sign-in page, chooses "I lost my key" and enters the code. The server then shows them a new key, and their old key and sign-ins stop working. Their data stays. Their agent keys, send keys and connected agents end too, unless they untick that box.`);
        console.log(`\nThe code is not a key, and you never see theirs. But whoever redeems the code gets the new key. If you redeemed it yourself you would be signed in as ${made.name}. They would notice: their key stops working, and their page says from then on that the key was replaced, and when.`);
      },

      async 'remove-user'() {
        const wanted = h.rest.join(' ').trim();
        if (!wanted) h.fail('Usage: node hale remove-user <name|id> --yes\nnode hale users lists the people.');
        const person = await pick(wanted);
        if (person.role === 'admin') h.fail('The admin cannot be removed.');
        if (!h.flags.has('--yes')) h.fail(`This deletes the account of ${person.name} and everything stored for them. It cannot be undone. To go ahead: node hale remove-user ${wanted} --yes`);
        const done = await h.api('/api/admin/users', { method: 'DELETE', body: { id: person.id } });
        console.log(h.asJson ? JSON.stringify({ ...done, id: person.id, name: person.name }) : `Removed ${person.name}. Their data, keys and sign-in are gone.`);
      },
    },
  };
}
