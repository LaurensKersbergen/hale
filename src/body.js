// What a request body is read into. Used by the server and by the processes that store sends.
import { gunzipSync } from 'node:zlib';

export class HttpError extends Error {
  constructor(status, message, headers) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

// Tells a sender that the next request may be gzipped (RFC 7694). An app that is newer than
// its server never sees this, and keeps sending plain JSON.
export const TAKES_GZIP = { 'Accept-Encoding': 'gzip' };

// A send may be gzipped: health data as JSON shrinks to about a ninth, and on a phone the
// upload is what takes the time. The limit counts for what comes out as well, so a small
// request cannot unpack into more than the server would have taken unpacked.
export function unpack(bytes, encoding, limit) {
  const name = String(encoding || 'identity').trim().toLowerCase();
  if (name === 'identity') return bytes;
  if (name !== 'gzip') throw new HttpError(415, 'Content-Encoding must be gzip, or left out.', TAKES_GZIP);
  try {
    return gunzipSync(bytes, { maxOutputLength: limit });
  } catch (err) {
    if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new HttpError(413, 'Request body too large.');
    throw new HttpError(400, 'Request body is not valid gzip.');
  }
}

export function parseBody(bytes) {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON.');
  }
}
