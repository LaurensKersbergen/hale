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
// read access. Codes live in memory for a minute; tokens live in the database of the person
// who approved (oauth.js).
import { createHmac, randomBytes } from 'node:crypto';
import { safeEqual, sha256 } from '../auth.js';
import { CODE_TTL, SCOPE, canonicalResource, isLoopbackRedirect, pkceMatches, redirectAllowed, readClientMetadata, validChallenge } from '../oauth.js';

const SMALL_BODY = 16 * 1024;
const TICKET_TTL_MS = 10 * 60_000;
const MAX_CODES = 2000;
const ONCE = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'resource', 'scope'];

// deps: { people, baseUrl, send, readBody, HttpError, take, documents, page }
//   take(kind, req)  counts a request against the limit for that kind; throws 429 beyond it
//   documents        looks up a client by the address of its metadata document
//   page(res)        answers with the web page
export function createOAuth({ people, baseUrl, send, readBody, HttpError, take, documents, page }) {
  // Signs the ticket that ties an approval to the request the person was shown. Made anew at
  // every start: a consent screen left open across a restart has to be loaded again.
  const secret = randomBytes(32);
  // sha256(code) -> what the code stands for. A code is never kept as it was sent.
  const codes = new Map();

  const resourceOf = (req) => canonicalResource(`${baseUrl(req)}/mcp`) || `${baseUrl(req)}/mcp`;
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
  //   { client, redirectUri, state, challenge, resource }
  async function check(req, query) {
    const p = new URLSearchParams(typeof query === 'string' ? query.slice(0, 8192) : '');
    if (ONCE.some((name) => p.getAll(name).length > 1)) return { fatal: 'A part of this request is given twice.' };
    const clientId = p.get('client_id');
    if (!clientId) return { fatal: 'This request does not say which app is asking (client_id).' };
    let client = null;
    if (clientId.startsWith('https://')) {
      try {
        client = await documents.resolve(clientId);
      } catch (err) {
        return { fatal: err.message };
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
    return { ...found, challenge: p.get('code_challenge'), resource: own };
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
      send(res, 200, { resource: resourceOf(req), authorization_servers: [baseUrl(req)], scopes_supported: [SCOPE], bearer_methods_supported: ['header'], resource_name: 'Hale' });
      return true;
    }
    if (method === 'GET' && path === '/.well-known/oauth-authorization-server') {
      take('discovery', req);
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
        scopes_supported: [SCOPE],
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
      const client = people.clients.register(read);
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
      const request = await check(req, url.search);
      // Without a client and a redirect address that fit together, nothing is sent anywhere.
      if (request.fatal) return send(res, 400, `Hale cannot handle this sign-in request.\n\n${request.fatal}\n`, { 'Content-Type': 'text/plain; charset=utf-8' }), true;
      if (request.error) return send(res, 302, null, { Location: back(req, request.redirectUri, request.state, request.error) }), true;
      page(res);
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
      const request = await check(req, body.query);
      if (request.fatal) throw new HttpError(400, request.fatal);
      if (request.error) return send(res, 200, { redirect: back(req, request.redirectUri, request.state, request.error) }), true;
      const userId = who.user?.id ?? null;

      if (path === '/api/oauth/consent') {
        const expires = Date.now() + TICKET_TTL_MS;
        send(res, 200, {
          client: { name: request.client.name, id: request.client.id },
          redirect_uri: request.redirectUri,
          redirect_host: new URL(request.redirectUri).host,
          // An app on this computer cannot prove which app it is.
          loopback: isLoopbackRedirect(request.redirectUri),
          scope: SCOPE,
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
      if (body.approve !== true) return send(res, 200, { redirect: back(req, request.redirectUri, request.state, { error: 'access_denied', error_description: 'The request was refused.' }) }), true;

      const now = Date.now();
      for (const [hash, entry] of codes) if (entry.expires <= now) codes.delete(hash);
      if (codes.size >= MAX_CODES) throw new HttpError(429, 'Too many sign-ins at once. Try again in a minute.', { 'Retry-After': String(CODE_TTL) });
      const code = randomBytes(32).toString('base64url');
      codes.set(sha256(code), { user: userId, clientId: request.client.id, clientName: request.client.name, redirectUri: request.redirectUri, challenge: request.challenge, resource: request.resource, expires: now + CODE_TTL * 1000, used: null });
      if (!request.client.document) people.clients.approved(request.client.id);
      send(res, 200, { redirect: back(req, request.redirectUri, request.state, { code }) });
      return true;
    }

    // --- codes and refresh tokens for tokens ---------------------------------------------------
    if (method === 'POST' && path === '/oauth/token') {
      take('token', req);
      if (!/^application\/x-www-form-urlencoded/i.test(req.headers['content-type'] || '')) return oauthError(res, 400, 'invalid_request', 'Send the request as application/x-www-form-urlencoded.'), true;
      const p = form(await readBody(req, SMALL_BODY));
      const pragma = { Pragma: 'no-cache' };
      const invalid = (description) => oauthError(res, 400, 'invalid_grant', description, pragma);
      const clientId = p('client_id');
      if (!clientId) return oauthError(res, 400, 'invalid_request', 'client_id is required.', pragma), true;
      const resource = p('resource') == null ? null : canonicalResource(p('resource')) || '';

      if (p('grant_type') === 'authorization_code') {
        const now = Date.now();
        const hash = sha256(String(p('code') ?? ''));
        const entry = codes.get(hash);
        if (!entry || entry.expires <= now) {
          codes.delete(hash);
          return invalid('This code is unknown or has expired.'), true;
        }
        // A code works once. Seen again, whatever it was traded for is ended as well.
        if (entry.used) {
          const handle = people.acquireById(entry.used.user);
          try {
            handle?.grants.end(entry.used.grant);
          } finally {
            handle?.release();
          }
          codes.delete(hash);
          return invalid('This code was used before.'), true;
        }
        entry.used = { user: entry.user, grant: null };
        if (!safeEqual(entry.clientId, clientId)) return invalid('This code was given to another client.'), true;
        if (p('redirect_uri') != null && !safeEqual(entry.redirectUri, p('redirect_uri'))) return invalid('redirect_uri is not the one the code was given for.'), true;
        if (!pkceMatches(p('code_verifier'), entry.challenge)) return invalid('code_verifier does not fit the code_challenge.'), true;
        if (resource != null && resource !== entry.resource) return oauthError(res, 400, 'invalid_target', 'resource is not the one the code was given for.', pragma), true;
        // The person may have been removed in the minute the code was valid.
        const handle = people.acquireById(entry.user);
        if (!handle) return invalid('This code is unknown or has expired.'), true;
        try {
          const { grant, ...tokens } = handle.grants.issue({ clientId: entry.clientId, clientName: entry.clientName, resource: entry.resource });
          entry.used.grant = grant;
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

    // --- the person ends a grant on the web page -----------------------------------------------
    const grantId = /^\/api\/oauth\/grants\/(\d+)$/.exec(path)?.[1];
    if (method === 'DELETE' && grantId) {
      const who = need(identify(req), 'owner');
      sameOrigin(req);
      if (!who.grants.end(Number(grantId))) throw new HttpError(404, 'There is no such connected agent.');
      send(res, 200, { ok: true });
      return true;
    }
    return false;
  }

  return {
    handle,
    resourceOf,
    // What a 401 on the MCP address says: where a client finds out how to sign in.
    challenge: (req, invalid = false) => `Bearer realm="hale", resource_metadata="${metadataUrl(req)}", scope="${SCOPE}"${invalid ? ', error="invalid_token", error_description="The access token is not valid here or has expired."' : ''}`,
  };
}
