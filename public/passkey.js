// Passkeys in the browser: signing in with the fingerprint, the face or the screen lock of
// this device, and no key to save. The server checks everything (src/passkeys.js); this
// file only asks the device, and hands over what it answers.
import { api } from './core.js';

const toB64 = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64 = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

// Whether this browser can make and use a passkey on this page. It takes a page that is
// served safely: HTTPS, or this computer itself.
// A passkey belongs to a name (olna.example, localhost), never to a bare number like 127.0.0.1.
const named = () => !/^[\d.]+$|:/.test(location.hostname);
export const passkeysHere = () => Boolean(window.isSecureContext && window.PublicKeyCredential && navigator.credentials && named());

// Whether a passkey was made or used in this browser. The sign-in page then opens with the
// one button at once, without asking the server first. It is a hint and nothing more: the
// server decides who gets in.
const HINT = 'hale-passkey';
export const passkeyUsedHere = () => passkeysHere() && localStorage.getItem(HINT) === '1';
export const rememberPasskey = (yes = true) => (yes ? localStorage.setItem(HINT, '1') : localStorage.removeItem(HINT));

// What this device calls it, so the page can say what the person will see next.
export function deviceWay(ua = navigator.userAgent) {
  if (/iPhone|iPad|iPod/.test(ua)) return 'Face ID or Touch ID';
  if (/Android/.test(ua)) return 'your fingerprint or screen lock';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'your fingerprint, your face or your screen lock';
}

// What the sign-in and join screens need before anyone is signed in: { passkeys, email }.
// Asked once; a server that cannot say counts as one without passkeys.
let signin = null;
export const signinInfo = () => (signin ??= api('/api/signin').catch(() => ({ passkeys: false, email: 'optional' })));
export const forgetSigninInfo = () => (signin = null);

// The person closed the question, or the device had no passkey to offer.
export const cancelled = (err) => ['NotAllowedError', 'AbortError'].includes(err?.name);

// Makes a passkey on this device for the person who is signed in, and has the server keep it.
export async function createPasskey() {
  const o = await api('/api/passkeys/options', { method: 'POST', body: {} });
  const made = await navigator.credentials.create({
    publicKey: {
      challenge: fromB64(o.challenge),
      rp: o.rp,
      user: { id: fromB64(o.user.id), name: o.user.name, displayName: o.user.display_name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: o.exclude.map((id) => ({ type: 'public-key', id: fromB64(id) })),
      attestation: 'none',
      timeout: 120000,
    },
  });
  const r = made.response;
  const kept = await api('/api/passkeys', {
    method: 'POST',
    body: { id: made.id, public_key: toB64(r.getPublicKey()), algorithm: r.getPublicKeyAlgorithm(), authenticator_data: toB64(r.getAuthenticatorData()), client_data: toB64(r.clientDataJSON) },
  });
  rememberPasskey();
  return kept;
}

// Asks the device to answer with a passkey it keeps for this address: what the server checks.
export async function passkeyAnswer() {
  const o = await api('/api/passkey/options', { method: 'POST', body: {} });
  const got = await navigator.credentials.get({ publicKey: { challenge: fromB64(o.challenge), rpId: o.rp_id, userVerification: 'required', timeout: 120000 } });
  const r = got.response;
  return { id: got.id, authenticator_data: toB64(r.authenticatorData), client_data: toB64(r.clientDataJSON), signature: toB64(r.signature) };
}

export async function signInWithPasskey() {
  const done = await api('/api/passkey/login', { method: 'POST', body: await passkeyAnswer() });
  rememberPasskey();
  return done;
}

// What went wrong, for the person: closing the question is not an error worth alarm.
export const passkeyProblem = (err, otherwise = 'Sign in with your key instead.') =>
  cancelled(err) ? `Nothing was chosen. Try again. ${otherwise}`.trim()
    : err?.name === 'InvalidStateError' ? 'This device already has a passkey for Olna.'
      : err?.status === 401 ? `Olna does not know that passkey. ${otherwise}`.trim()
        : err?.status === 429 ? 'Too many attempts. Try again in 15 minutes.'
          : err?.message || 'That did not work. Try again.';
