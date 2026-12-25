// Passkeys (WebAuthn): signing in with the fingerprint, the face or the PIN of a device, and
// no key to save. This file checks what a browser sends; accounts.js keeps the passkeys and
// decides who they belong to.
//
// A passkey is a key pair made on the person's device for this address alone. The server
// keeps the public half. To sign in, the server sends a challenge it made up, the device
// signs it after it recognised the person, and the server checks the signature. Nothing
// that is stored here can be used to sign in somewhere else, or here.
//
// Olna asks for no attestation: it does not need to know who built the device. So at
// registration nothing proves where the public key came from, with or without parsing the
// attestation object. What counts is that the person was signed in when they added it. The
// browser hands the page the key in a standard form (SPKI), and that is what is stored.
import { createHash, createPublicKey, timingSafeEqual, verify } from 'node:crypto';

// The kinds of key Olna takes, by their COSE number: ES256, RS256 and EdDSA.
export const ALGORITHMS = { '-7': { type: 'ec', hash: 'sha256' }, '-257': { type: 'rsa', hash: 'sha256' }, '-8': { type: 'ed25519', hash: null } };
export const CHALLENGE_MINUTES = 5;
export const MAX_PASSKEYS = 10;

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
// What a browser sends as base64url, as bytes. Null when it is something else or too long.
export function fromB64(text, most = 4096) {
  if (typeof text !== 'string' || !text || text.length > most || !B64URL_RE.test(text)) return null;
  return Buffer.from(text, 'base64url');
}
export const toB64 = (bytes) => Buffer.from(bytes).toString('base64url');

const sha256 = (data) => createHash('sha256').update(data).digest();
const same = (a, b) => a.length === b.length && timingSafeEqual(a, b);

// The address the passkeys of this server belong to: { origin, rpId }. A passkey made for
// one address does not work on another, so a server that moves keeps its keys as the way back.
export function relyingParty(baseUrl) {
  const url = new URL(baseUrl);
  return { origin: url.origin, rpId: url.hostname };
}

// What the browser says it signed for. The challenge is the one the server sent, the page
// is this server's own, and it was for making or for using a passkey, never the other.
function clientData(bytes, { type, challenge, origin }) {
  let data;
  try {
    data = JSON.parse(bytes.toString('utf8'));
  } catch {
    return 'The browser sent something that is not a passkey answer.';
  }
  if (data?.type !== type) return 'This answer is for something else.';
  if (typeof data.challenge !== 'string' || data.challenge !== challenge) return 'This took too long. Try again.';
  if (data.origin !== origin) return 'This passkey answer comes from another address.';
  if (data.crossOrigin === true) return 'A passkey cannot be used from inside another page.';
  return null;
}

// What the device says about itself: which address it signed for, and that the person was
// there and was recognised (fingerprint, face or PIN).
//   { flags, count, credentialId } | { error }
function authenticatorData(bytes, rpId, { attested = false } = {}) {
  if (bytes.length < 37) return { error: 'The device sent an answer that is too short.' };
  if (!same(bytes.subarray(0, 32), sha256(rpId))) return { error: 'This passkey belongs to another address.' };
  const flags = bytes[32];
  if (!(flags & 0x01)) return { error: 'The device did not confirm that you were there.' };
  if (!(flags & 0x04)) return { error: 'The device did not check that it was you. Turn on its screen lock and try again.' };
  const count = bytes.readUInt32BE(33);
  if (!attested) return { flags, count };
  if (!(flags & 0x40) || bytes.length < 55) return { error: 'The device sent no passkey.' };
  const length = bytes.readUInt16BE(53);
  if (length < 1 || length > 1023 || bytes.length < 55 + length) return { error: 'The device sent no passkey.' };
  return { flags, count, credentialId: bytes.subarray(55, 55 + length) };
}

// A new passkey, as the browser hands it over after the person made it.
//   sent      { id, public_key, algorithm, authenticator_data, client_data }, base64url
//   expected  { challenge, origin, rpId }
// Returns { id, publicKey, algorithm, count } to store, or { error } in words for the person.
export function verifyRegistration(sent, expected) {
  const id = fromB64(sent?.id, 1400);
  const key = fromB64(sent?.public_key, 2048);
  const auth = fromB64(sent?.authenticator_data, 4096);
  const client = fromB64(sent?.client_data, 4096);
  const algorithm = ALGORITHMS[String(sent?.algorithm)];
  if (!id || !key || !auth || !client) return { error: 'The browser sent no passkey.' };
  if (!algorithm) return { error: 'This device makes a kind of passkey Olna does not take.' };
  const wrong = clientData(client, { type: 'webauthn.create', ...expected });
  if (wrong) return { error: wrong };
  const data = authenticatorData(auth, expected.rpId, { attested: true });
  if (data.error) return data;
  if (!same(data.credentialId, id)) return { error: 'The passkey and its number do not belong together.' };
  let parsed;
  try {
    parsed = createPublicKey({ key, format: 'der', type: 'spki' });
  } catch {
    return { error: 'The passkey of this device cannot be read.' };
  }
  if (parsed.asymmetricKeyType !== algorithm.type) return { error: 'The passkey of this device is not the kind it says it is.' };
  if (algorithm.type === 'ec' && parsed.asymmetricKeyDetails?.namedCurve !== 'prime256v1') return { error: 'This device makes a kind of passkey Olna does not take.' };
  if (algorithm.type === 'rsa' && (parsed.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) return { error: 'The passkey of this device is too weak.' };
  return { id: toB64(id), publicKey: toB64(key), algorithm: Number(sent.algorithm), count: data.count };
}

// A passkey being used: the device signed the challenge with the key it keeps.
//   sent      { id, authenticator_data, client_data, signature }, base64url
//   stored    { publicKey, algorithm } as kept at registration
//   expected  { challenge, origin, rpId }
// Returns { count } or { error }.
export function verifyAssertion(sent, stored, expected) {
  const auth = fromB64(sent?.authenticator_data, 4096);
  const client = fromB64(sent?.client_data, 4096);
  const signature = fromB64(sent?.signature, 2048);
  const algorithm = ALGORITHMS[String(stored?.algorithm)];
  if (!auth || !client || !signature || !algorithm) return { error: 'The browser sent no passkey answer.' };
  const wrong = clientData(client, { type: 'webauthn.get', ...expected });
  if (wrong) return { error: wrong };
  const data = authenticatorData(auth, expected.rpId);
  if (data.error) return data;
  let ok = false;
  try {
    const key = createPublicKey({ key: fromB64(stored.publicKey, 4096), format: 'der', type: 'spki' });
    ok = verify(algorithm.hash, Buffer.concat([auth, sha256(client)]), key, signature);
  } catch {
    ok = false;
  }
  return ok ? { count: data.count } : { error: 'This passkey did not answer as it should.' };
}

// A name for a passkey when the person gave none: the kind of device, from what the browser
// says it runs on. Only a label for the person's own list.
export function deviceName(userAgent) {
  const ua = String(userAgent || '');
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android phone';
  if (/Macintosh|Mac OS X/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  if (/CrOS/.test(ua)) return 'Chromebook';
  if (/Linux/.test(ua)) return 'Linux computer';
  return 'Passkey';
}
