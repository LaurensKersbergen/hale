// OAuth sign-in for agents: Hale is the authorization server for its own MCP address.
// Written against the MCP authorization specification, revision 2026-07-28.
//
//   GET  /.well-known/oauth-protected-resource[/mcp]   what protects /mcp (RFC 9728)
//   GET  /.well-known/oauth-authorization-server       where the addresses below are (RFC 8414)
//   POST /oauth/register                               a client registers itself (RFC 7591)
//   GET  /oauth/authorize                              shows the page where the person approves
//   POST /api/oauth/consent, /api/oauth/decision       what that page calls, signed in
//   POST /oauth/token                                  a code or a refresh token for tokens
//   POST /oauth/revoke                                 RFC 7009
//
// Only the authorization code flow with PKCE (S256), only clients without a secret, only
// read access. A client may ask for part of the data with its scope ("read:sleep read:workouts",
// see permissions.js); the person ticks what it may read, and that is what the grant holds.
// Codes live in memory for a minute; tokens live in the database of the person who approved
// (oauth.js).
//
// The browser is sent to a client's address in three cases only: a signed-in person approved,
// a signed-in person refused, or the request is wrong and comes from a client that this
// signed-in person has connected. Every other problem is shown on a page of Hale itself, so
// nobody can use this server to send a stranger's browser somewhere.
import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual, sha256 } from '../auth.js';
import * as logger from '../log.js';
import { ACCESS_TTL, CODE_TTL, REFRESH_RE, SCOPE, canonicalResource, isLoopbackRedirect, pkceMatches, redirectAllowed, readClientMetadata, validChallenge } from '../oauth.js';
import { AREAS, SCOPES, areaList, areasText, checkAreas, checkWrites, proposedAreas, proposedWrites, requestedAreas, sameAsLast, requestedWrites, scopeOf, scopeParts, splitChoices, writeList, writeScope } from '../permissions.js';
import { follow, turnOff, turnOn } from '../always-on.js';

// A step-up: the grant this client holds, and what it asks for that the grant lacks, as boxes.
// Null when the client holds nothing yet, or asks for nothing new: then the whole screen shows.
//   { grant, held: { areas, writes }, items }
// Events (meals, the cycle, pregnancy) are never ticked by themselves, here either.
// What the person said no to before does not count as new: Olna never sends an agent to ask
// for that (app.js), so a client asking for it again is signing in afresh, and gets the whole
// screen as the first time.
function stepUpOf(existing, request) {
  if (!existing) return null;
  const held = scopeParts(existing.scope);
  const open = (scope) => !existing.declined.includes(scope);
  const askedAreas = request.requested ?? AREAS;
  const askedWrites = request.requestedWrites ?? [];
  const items = [
    ...areaList().filter((i) => askedAreas.includes(i.area) && !held.areas.includes(i.area) && open(`read:${i.area}`)).map((i) => ({ ...i, requested: true, checked: i.area !== 'events' })),
    ...writeList().filter((i) => askedWrites.includes(i.area.slice(6)) && !held.writes.includes(i.area.slice(6)) && open(i.area)).map((i) => ({ ...i, requested: true, checked: true })),
  ];
  return items.length ? { grant: existing.id, held, items } : null;
}

// The scope a box stands for: read:<area>, or write:<area> as it is.
const itemScope = (item) => (item.write ? item.area : `read:${item.area}`);

// Ticked boxes as { areas, writes }, where none of either is fine.
function splitAll(list) {
  const items = Array.isArray(list) ? list : typeof list === 'string' ? list.split(',') : null;
  if (!items) throw new Error('areas must be the list of ticked boxes.');
  const isWrite = (x) => typeof x === 'string' && /^\s*write:/i.test(x);
  const reads = items.filter((x) => !isWrite(x));
  return { areas: reads.length ? checkAreas(reads) : [], writes: checkWrites(items.filter(isWrite)) };
}

const SMALL_BODY = 16 * 1024;
const TICKET_TTL_MS = 10 * 60_000;
const MAX_CODES = 2000;
// Codes that were traded in, and approval tickets that were used, are remembered for a while.
const MAX_REMEMBERED = 10_000;
const NO_ADDRESS = 'Agents cannot sign in here yet: this server does not know its own address. Whoever runs it has to set PUBLIC_URL to the address it is reached at, for example https://hale.example.com.';
const BAD_DOCUMENT = 'The client metadata document of this app could not be fetched, or it is not valid.';
const ONCE = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'resource', 'scope'];

// deps: { people, baseUrl, served, send, readBody, HttpError, take, addressOf, documents, page, maxCodes }
//   served(req)      false when this server cannot say what its own address is: no public
//                    address was set, and the request did not come in on this computer or
//                    the local network
//   take(kind, req)  counts a request against the limit for that kind; throws 429 beyond it
//   addressOf(req)   the address a request comes from, for the limit on registrations per address
//   documents        looks up a client by the address of its metadata document
//   page(res)        answers with the web page
//   maxCodes         how many codes may wait to be traded in at once
export function createOAuth({ people, baseUrl, served = () => true, send, readBody, HttpError, take, addressOf = () => '', documents, page, maxCodes = MAX_CODES }) {
  // Signs the ticket that ties an approval to the request the person was shown. Made anew at
  // every start: a consent screen left open across a restart has to be loaded again.
  const secret = randomBytes(32);
  // sha256(code) -> what the code stands for. A code is never kept as it was sent.
  const codes = new Map();
  // sha256(code) -> { user, grant, forget } for a code that was traded in. Kept for as long as
  // the access token it gave works, so that the same code turning up again ends that grant.
  const spent = new Map();
  // Tickets that were used: the mac -> when the ticket runs out. A ticket decides once.
  const usedTickets = new Map();
  // Keeps a list of remembered things short: what ran out goes, then the oldest.
  const trim = (map, gone) => {
    for (const [key, value] of map) if (gone(value)) map.delete(key);
    for (const key of map.keys()) {
      if (map.size < MAX_REMEMBERED) break;
      map.delete(key);
    }
  };

  // Null where the server does not know its own address: no token is for such a place.
  const resourceOf = (req) => (served(req) ? canonicalResource(`${baseUrl(req)}/mcp`) || `${baseUrl(req)}/mcp` : null);
  const metadataUrl = (req) => `${baseUrl(req)}/.well-known/oauth-protected-resource/mcp`;
  const oauthError = (res, status, error, description, headers) => send(res, status, { error, error_description: description }, headers);

  // The address the browser goes back to: the client's own, with the answer and nothing else.
  function back(req, redirectUri, state, answer) {
    const to = new URL(redirectUri);
    for (const [key, value] of Object.entries(answer)) to.searchParams.set(key, value);
    if (state != null) to.searchParams.set('state', state);
    to.searchParams.set('iss', baseUrl(req));
    return to.href;
  }

  // Checks an authorization request. Used when the browser arrives, when the page asks what
  // to show, and again when the person decides, so nothing is trusted from one step to the next.
  //   { fatal }                                  cannot be sent back to the client: no known client or redirect address
  //   { client, redirectUri, state, error }      to be sent back to the client as an error
  //   { client, redirectUri, state, challenge, resource, requested }
  //   requested: the areas the client asked for in its scope, or null for everything
  async function check(req, query) {
    const p = new URLSearchParams(typeof query === 'string' ? query.slice(0, 8192) : '');
    if (ONCE.some((name) => p.getAll(name).length > 1)) return { fatal: 'A part of this request is given twice.' };
    const clientId = p.get('client_id');
    if (!clientId) return { fatal: 'This request does not say which app is asking (client_id).' };
    let client = null;
    if (clientId.startsWith('https://')) {
      try {
        // Fetching is work a stranger can ask for, so it is counted per address.
        client = await documents.resolve(clientId, Date.now(), { beforeFetch: () => take('document', req) });
      } catch (err) {
        if (err instanceof HttpError) throw err;
        if (err.local) return { fatal: err.message };
        // What the other server answered stays here: the caller may be anyone, and would
        // otherwise learn what is at an address only this server can reach.
        logger.warn('a client metadata document was refused', { reason: err.message });
        return { fatal: BAD_DOCUMENT };
      }
    } else client = people.clients.get(clientId);
    if (!client) return { fatal: 'This app is not known to this server. It has to register first.' };
    const redirectUri = p.get('redirect_uri');
    if (!redirectAllowed(client.redirectUris, redirectUri)) return { fatal: 'The address this request wants to return to is not one the app registered.' };

    const found = { client, redirectUri, state: p.get('state') };
    const refuse = (error, description) => ({ ...found, error: { error, error_description: description } });
    if (p.get('response_type') !== 'code') return refuse('unsupported_response_type', 'Only response_type=code is supported.');
    if (!validChallenge(p.get('code_challenge'))) return refuse('invalid_request', 'A PKCE code_challenge of 43 to 128 characters is required.');
    if (p.get('code_challenge_method') !== 'S256') return refuse('invalid_request', 'code_challenge_method must be S256.');
    const own = resourceOf(req);
    // Without a resource the token is for the one thing there is here. Another one is refused.
    if (p.get('resource') != null && canonicalResource(p.get('resource')) !== own) return refuse('invalid_target', `This server gives tokens for ${own} only.`);
    return { ...found, challenge: p.get('code_challenge'), resource: own, requested: requestedAreas(p.get('scope')), requestedWrites: requestedWrites(p.get('scope')) };
  }

  // True when this signed-in person has connected this client. Only then is a wrong request
  // answered at the client's address.
  const connectedBefore = (who, request) => Boolean(who.owner && who.grants?.hasClient(request.client.id));

  // True for a refresh token that is in someone's file here.
  function knownRefresh(token) {
    if (typeof token !== 'string' || !REFRESH_RE.test(token)) return false;
    const handle = people.acquireByToken(token);
    try {
      return Boolean(handle?.grants.knowsRefresh(token));
    } finally {
      handle?.release();
    }
  }

  const ticketFor = (userId, request, expires) =>
    createHmac('sha256', secret).update(JSON.stringify([userId ?? 0, request.client.id, request.redirectUri, request.state, request.challenge, request.resource, expires])).digest('base64url');

  function form(text) {
    const p = new URLSearchParams(text);
    return (name) => p.get(name);
  }

  async function handle({ req, res, path, method, url, identify, need, readJson, sameOrigin }) {
    // --- discovery ---------------------------------------------------------------------------
    if (method === 'GET' && (path === '/.well-known/oauth-protected-resource' || path === '/.well-known/oauth-protected-resource/mcp')) {
      take('discovery', req);
      if (!served(req)) return oauthError(res, 503, 'temporarily_unavailable', NO_ADDRESS), true;
      send(res, 200, { resource: resourceOf(req), authorization_servers: [baseUrl(req)], scopes_supported: SCOPES, bearer_methods_supported: ['header'], resource_name: 'Olna' });
      return true;
    }
    if (method === 'GET' && path === '/.well-known/oauth-authorization-server') {
      take('discovery', req);
      if (!served(req)) return oauthError(res, 503, 'temporarily_unavailable', NO_ADDRESS), true;
      const base = baseUrl(req);
      send(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        revocation_endpoint: `${base}/oauth/revoke`,
        response_types_supported: ['code'],
        response_modes_supported: ['query'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['none'],
        revocation_endpoint_auth_methods_supported: ['none'],
        scopes_supported: SCOPES,
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
      });
      return true;
    }

    // --- a client registers itself ---------------------------------------------------------------
    if (method === 'POST' && path === '/oauth/register') {
      take('register', req);
      const read = readClientMetadata(await readJson(req, SMALL_BODY));
      if (read.error) return oauthError(res, 400, read.error, read.description), true;
      const client = people.clients.register(read, Date.now(), addressOf(req));
      if (!client) throw new HttpError(429, 'Too many apps registered here in the last minutes. Try again later.', { 'Retry-After': '600' });
      send(res, 201, {
        client_id: client.id,
        client_id_issued_at: client.created,
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      });
      return true;
    }

    // --- the browser arrives with a request --------------------------------------------------
    if (method === 'GET' && path === '/oauth/authorize') {
      take('authorize', req);
      const plain = (status, why) => send(res, status, `Olna cannot handle this sign-in request.\n\n${why}\n`, { 'Content-Type': 'text/plain; charset=utf-8' });
      if (!served(req)) return plain(503, NO_ADDRESS), true;
      const request = await check(req, url.search);
      // Without a client and a redirect address that fit together, nothing is sent anywhere.
      if (request.fatal) return plain(400, request.fatal), true;
      // A request that is wrong is answered here, on this page. Registering is open to
      // anyone, so the address in it may be anyone's. It is answered at the client only for
      // a signed-in person who connected that client.
      if (request.error) {
        if (connectedBefore(identify(req), request)) return send(res, 302, null, { Location: back(req, request.redirectUri, request.state, request.error) }), true;
        return plain(400, request.error.error_description), true;
      }
      await page(res);
      return true;
    }

    // --- the page asks what to show, and reports what the person decided -----------------------
    if (method === 'POST' && (path === '/api/oauth/consent' || path === '/api/oauth/decision')) {
      const who = need(identify(req), 'owner');
      sameOrigin(req);
      // A browser says where a request comes from. Another site does not get to approve.
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin') throw new HttpError(403, 'Cross-origin request refused.');
      const body = await readJson(req, SMALL_BODY);
      if (!served(req)) throw new HttpError(503, NO_ADDRESS);
      const request = await check(req, body.query);
      if (request.fatal) throw new HttpError(400, request.fatal);
      if (request.error) {
        if (connectedBefore(who, request)) return send(res, 200, { redirect: back(req, request.redirectUri, request.state, request.error) }), true;
        throw new HttpError(400, request.error.error_description);
      }
      const userId = who.user?.id ?? null;
      // Step-up: a client this person connected before asks again for more (the MCP
      // address answered 403 insufficient_scope). The screen then shows only what is new, and
      // what the person approves is added to what the agent holds.
      const delta = stepUpOf(who.grants?.forClient(request.client.id, request.resource), request);

      if (path === '/api/oauth/consent') {
        // Someone is looking at this client right now: newer registrations do not push it out.
        if (!request.client.document) people.clients.seen(request.client.id);
        const expires = Date.now() + TICKET_TTL_MS;
        // Approved another agent before: the boxes start as they are for that one.
        const same = delta ? null : sameAsLast(who.grants?.list(), request.client.id, { requested: request.requested, requestedWrites: request.requestedWrites });
        const ticked = { areas: same?.areas ?? proposedAreas(request.requested), writes: same?.writes ?? proposedWrites(request.requestedWrites) };
        send(res, 200, {
          client: { name: request.client.name, id: request.client.id },
          redirect_uri: request.redirectUri,
          redirect_host: new URL(request.redirectUri).host,
          // An app on this computer cannot prove which app it is.
          loopback: isLoopbackRedirect(request.redirectUri),
          // What the client asked for, and a box for each area: ticked are those it asked for,
          // except meals, the cycle and pregnancy, which the person has to tick themselves.
          // After them a box for each thing an agent can write (write:memory), ticked for an
          // agent that asks for nothing in particular, as Supermemory does.
          scope: scopeOf(request.requested, request.requestedWrites ?? []),
          areas: delta
            ? delta.items
            : [
                ...areaList().map((item) => ({ ...item, requested: (request.requested ?? AREAS).includes(item.area), checked: ticked.areas.includes(item.area) })),
                ...writeList().map((item) => ({ ...item, requested: (request.requestedWrites ?? []).some((w) => writeScope(w) === item.area), checked: ticked.writes.some((w) => writeScope(w) === item.area) })),
              ],
          // With a step-up: what the agent may do already, in plain words. Only areas holds
          // the boxes for what is new.
          // The agent whose boxes these start as, and what it may do that was not carried over.
          ...(same ? { same_as: { name: same.name, more: same.more } } : {}),
          ...(delta ? { existing: { reads: areasText(delta.held.areas.length === AREAS.length ? null : delta.held.areas), writes: delta.held.writes } } : {}),
          resource: request.resource,
          person: who.user?.name ?? null,
          ticket: `${expires}.${ticketFor(userId, request, expires)}`,
        });
        return true;
      }

      // The ticket was handed to this person's own page for this very request. A request
      // made up elsewhere does not have one.
      const [expires, mac] = String(body.ticket ?? '').split('.');
      if (!/^\d+$/.test(expires || '') || !mac || !safeEqual(mac, ticketFor(userId, request, Number(expires))) || Number(expires) <= Date.now()) {
        throw new HttpError(400, 'This approval screen is too old. Start connecting again from the app.');
      }
      const now = Date.now();
      for (const [hash, entry] of codes) if (entry.expires <= now) codes.delete(hash);
      if (body.approve === true && codes.size >= maxCodes) throw new HttpError(429, 'Too many sign-ins at once. Try again in a minute.', { 'Retry-After': String(CODE_TTL) });
      // A ticket decides once. Whoever gets hold of one that was used cannot approve with it again.
      trim(usedTickets, (until) => until <= now);
      if (usedTickets.has(mac)) throw new HttpError(400, 'This approval screen was used already. Start connecting again from the app.');
      usedTickets.set(mac, Number(expires));
      if (body.approve !== true) {
        // Refusing more for an agent that is connected already keeps what it has, and the
        // agent is not sent to ask for this again (app.js).
        if (delta) who.grants.decline(delta.grant, delta.items.map(itemScope));
        return send(res, 200, { redirect: back(req, request.redirectUri, request.state, { error: 'access_denied', error_description: 'The request was refused.' }) }), true;
      }
      // What the person ticked: read areas, and write:<area> for what it may write. Without a
      // list, what the screen ticks by itself.
      let areas;
      let writes;
      // What the screen offered ticked, or the client asked for, that the person left unticked.
      let declined = [];
      try {
        if (delta) {
          // Only the new boxes count: what was ticked is added to what the agent holds when
          // the code is traded (oauth.js issue). An empty list adds nothing.
          const chosen = body.areas === undefined ? { areas: delta.items.filter((i) => i.checked && !i.write).map((i) => i.area), writes: delta.items.filter((i) => i.checked && i.write).map((i) => i.area.slice(6)) } : splitAll(body.areas);
          const offered = new Set(delta.items.map((i) => i.area));
          if ([...chosen.areas, ...chosen.writes.map(writeScope)].some((x) => !offered.has(x))) throw new Error('Tick only what the screen offers.');
          areas = chosen.areas;
          writes = chosen.writes;
          declined = delta.items.filter((i) => !(i.write ? chosen.writes.map(writeScope).includes(i.area) : chosen.areas.includes(i.area))).map(itemScope);
        } else if (body.areas === undefined) {
          // As the screen stood: the same as the last agent when there is one.
          const same = sameAsLast(who.grants?.list(), request.client.id, { requested: request.requested, requestedWrites: request.requestedWrites });
          areas = same?.areas ?? proposedAreas(request.requested);
          writes = same?.writes ?? proposedWrites(request.requestedWrites);
          declined = (request.requested ?? AREAS).filter((a) => !areas.includes(a)).map((a) => `read:${a}`);
        } else {
          const chosen = splitChoices(body.areas);
          areas = chosen.areas;
          writes = chosen.writes ?? [];
          // What the client asked for, or the screen ticked, and the person left out was decided.
          // The rest stays open for the agent to ask for when it needs it (step-up): an area a
          // narrow client did not ask for, and the settings, never ticked by themselves.
          const offeredWrites = [...proposedWrites(request.requestedWrites), ...(request.requestedWrites ?? [])];
          declined = [...(request.requested ?? AREAS).filter((a) => !(areas ?? AREAS).includes(a)).map((a) => `read:${a}`), ...offeredWrites.filter((w) => !writes.includes(w)).map(writeScope)];
        }
      } catch (err) {
        usedTickets.delete(mac);
        throw new HttpError(400, err.message);
      }

      const code = randomBytes(32).toString('base64url');
      codes.set(sha256(code), { user: userId, clientId: request.client.id, clientName: request.client.name, redirectUri: request.redirectUri, challenge: request.challenge, resource: request.resource, areas, writes, declined: [...new Set(declined)], grant: delta?.grant ?? null, expires: now + CODE_TTL * 1000, used: null });
      if (!request.client.document) people.clients.approved(request.client.id);
      send(res, 200, { redirect: back(req, request.redirectUri, request.state, { code }) });
      return true;
    }

    // --- codes and refresh tokens for tokens ---------------------------------------------------
    if (method === 'POST' && path === '/oauth/token') {
      if (!/^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) {
        take('token', req);
        return oauthError(res, 400, 'invalid_request', 'Send the request as application/x-www-form-urlencoded.'), true;
      }
      const p = form(await readBody(req, SMALL_BODY));
      // The code or the refresh token is looked at first, like a key at sign-in: a request
      // that carries one this server knows is never refused because of what others sent.
      // Behind a proxy all callers can look like one address, so the limit is for the rest.
      const codeHash = sha256(String(p('code') ?? ''));
      const known = p('grant_type') === 'authorization_code' ? codes.has(codeHash) || spent.has(codeHash) : p('grant_type') === 'refresh_token' ? knownRefresh(p('refresh_token')) : false;
      if (!known) take('token', req);
      const pragma = { Pragma: 'no-cache' };
      const invalid = (description) => oauthError(res, 400, 'invalid_grant', description, pragma);
      const clientId = p('client_id');
      if (!clientId) return oauthError(res, 400, 'invalid_request', 'client_id is required.', pragma), true;
      const resource = p('resource') == null ? null : canonicalResource(p('resource')) || '';

      if (p('grant_type') === 'authorization_code') {
        const now = Date.now();
        const hash = codeHash;
        // A code works once. Seen again while the access token it gave still works, whatever
        // it was traded for is ended as well.
        const was = spent.get(hash);
        if (was && was.forget > now) {
          const handle = people.acquireById(was.user);
          try {
            handle?.grants.end(was.grant);
          } finally {
            handle?.release();
          }
          return invalid('This code was used before.'), true;
        }
        spent.delete(hash);
        const entry = codes.get(hash);
        if (!entry || entry.expires <= now) {
          codes.delete(hash);
          return invalid('This code is unknown or has expired.'), true;
        }
        // An attempt that failed used the code up as well.
        if (entry.used) {
          codes.delete(hash);
          return invalid('This code was used before.'), true;
        }
        entry.used = true;
        if (!safeEqual(entry.clientId, clientId)) return invalid('This code was given to another client.'), true;
        if (p('redirect_uri') != null && !safeEqual(entry.redirectUri, p('redirect_uri'))) return invalid('redirect_uri is not the one the code was given for.'), true;
        if (!pkceMatches(p('code_verifier'), entry.challenge)) return invalid('code_verifier does not fit the code_challenge.'), true;
        if (resource != null && resource !== entry.resource) return oauthError(res, 400, 'invalid_target', 'resource is not the one the code was given for.', pragma), true;
        // The person may have been removed in the minute the code was valid.
        const handle = people.acquireById(entry.user);
        if (!handle) return invalid('This code is unknown or has expired.'), true;
        try {
          const issued = handle.grants.issue({ clientId: entry.clientId, clientName: entry.clientName, resource: entry.resource, areas: entry.areas, writes: entry.writes, declined: entry.declined, grant: entry.grant });
          codes.delete(hash);
          // A step-up for an agent the person ended in the meantime: nothing to add to.
          if (!issued) return invalid('This agent was disconnected. Connect it again.'), true;
          const { grant, ...tokens } = issued;
          trim(spent, (kept) => kept.forget <= now);
          spent.set(hash, { user: entry.user, grant, forget: now + ACCESS_TTL * 1000 });
          send(res, 200, tokens, pragma);
        } finally {
          handle.release();
        }
        return true;
      }

      if (p('grant_type') === 'refresh_token') {
        const handle = people.acquireByToken(p('refresh_token'));
        if (!handle) return invalid('This refresh token is not valid.'), true;
        try {
          const { grant: _grant, ...result } = handle.grants.refresh(p('refresh_token'), { clientId, resource });
          if (result.error === 'invalid_target') oauthError(res, 400, 'invalid_target', 'resource is not the one this token was given for.', pragma);
          else if (result.error) invalid('This refresh token is not valid.');
          else send(res, 200, result, pragma);
        } finally {
          handle.release();
        }
        return true;
      }
      return oauthError(res, 400, 'unsupported_grant_type', 'grant_type must be authorization_code or refresh_token.', pragma), true;
    }

    // --- a client hands a token back -------------------------------------------------------------
    if (method === 'POST' && path === '/oauth/revoke') {
      take('token', req);
      if (!/^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) return oauthError(res, 400, 'invalid_request', 'Send the request as application/x-www-form-urlencoded.'), true;
      const p = form(await readBody(req, SMALL_BODY));
      if (!p('token')) return oauthError(res, 400, 'invalid_request', 'token is required.'), true;
      const handle = people.acquireByToken(p('token'));
      try {
        handle?.grants.revokeToken(p('token'), p('client_id'));
      } finally {
        handle?.release();
      }
      // The answer is the same whether or not the token existed.
      send(res, 200, {});
      return true;
    }

    // --- the person ends a grant, or changes what it may read --------------------------------
    const grantId = /^\/api\/oauth\/grants\/(\d+)$/.exec(path)?.[1];
    if (method === 'DELETE' && grantId) {
      const who = need(identify(req), 'owner');
      sameOrigin(req);
      if (!who.grants.end(Number(grantId))) throw new HttpError(404, 'There is no such connected agent.');
      // The key its hook fetched the context with goes with it.
      turnOff(who.db, who.auth, Number(grantId));
      send(res, 200, { ok: true });
      return true;
    }
    // Always on for one agent (always-on.js): { "on": true, "how": "line" | "key" } or
    // { "on": false }. With how "key" the answer holds the key and the address, this one time.
    const alwaysId = /^\/api\/oauth\/grants\/(\d+)\/always-on$/.exec(path)?.[1];
    if (method === 'PUT' && alwaysId) {
      const who = need(identify(req), 'owner');
      sameOrigin(req);
      const body = await readJson(req, SMALL_BODY);
      if (typeof body?.on !== 'boolean') throw new HttpError(400, 'Send on: true or false.');
      const agent = who.grants.list().find((a) => a.id === Number(alwaysId));
      if (!agent) throw new HttpError(404, 'There is no such connected agent.');
      if (!body.on) {
        turnOff(who.db, who.auth, agent.id);
        send(res, 200, { ok: true, always_on: null });
        return true;
      }
      let made;
      try {
        made = turnOn(who.db, who.auth, agent, body.how);
      } catch (err) {
        if (err instanceof RangeError) throw new HttpError(400, err.message);
        throw err;
      }
      send(res, 200, { ok: true, always_on: made.how, ...(made.key ? { key: made.key } : {}) });
      return true;
    }
    // { "areas": ["sleep", "workouts"] } or { "areas": "all" }, and { "writes": ["memory"] } or
    // { "writes": "none" }. What is left out stays as it is. It counts from the agent's next
    // request, also with the access token it holds now.
    if (method === 'PUT' && grantId) {
      const who = need(identify(req), 'owner');
      sameOrigin(req);
      const body = await readJson(req, SMALL_BODY);
      if (!body || typeof body !== 'object' || !('areas' in body || 'writes' in body)) throw new HttpError(400, 'Send areas: the list of what this agent may read, or "all"; or writes: what it may write, such as ["memory"] or "none".');
      let changed;
      try {
        // A list from the screen may hold write:memory next to the read areas.
        const chosen = body.areas === undefined ? { areas: undefined, writes: undefined } : splitChoices(body.areas);
        changed = who.grants.limit(Number(grantId), chosen.areas === undefined && body.areas === undefined ? undefined : chosen.areas, body.writes !== undefined ? body.writes : chosen.writes);
      } catch (err) {
        throw new HttpError(400, err.message);
      }
      if (!changed) throw new HttpError(404, 'There is no such connected agent.');
      const agent = who.grants.list().find((a) => a.id === Number(grantId));
      if (agent) follow(who.db, who.auth, agent);
      send(res, 200, { ok: true, agent });
      return true;
    }
    return false;
  }

  return {
    handle,
    resourceOf,
    // Forgets the codes that wait to be traded in for this person, so an approval given a
    // moment before their agents were ended does not become a token after it.
    dropCodes(userId) {
      for (const [hash, entry] of codes) if (entry.user === userId) codes.delete(hash);
    },
    // What a 401 on the MCP address says: where a client finds out how to sign in.
    // Where the server does not know its own address there is nowhere to point at.
    // Step-up (MCP authorization, "Scope Challenge Handling"): the token is fine, but the call
    // needs a scope it lacks. scope holds what it has and what it needs, so a client that
    // signs in again with exactly that loses nothing (2025-11-25 and 2026-07-28 alike).
    insufficient(req, scope, description) {
      const plain = String(description).replace(/["\\\r\n]/g, "'");
      return `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${metadataUrl(req)}", error_description="${plain}"`;
    },
    challenge(req, invalid = false) {
      const error = invalid ? ', error="invalid_token", error_description="The access token is not valid here or has expired."' : '';
      return served(req) ? `Bearer realm="hale", resource_metadata="${metadataUrl(req)}", scope="${SCOPE}"${error}` : `Bearer realm="hale"${error}`;
    },
  };
}
