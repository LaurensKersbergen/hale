// Routes of this part of Hale. Called for every request that the core routes did not answer.
// Return true after sending a response, false to let the next handler look at the request.
//
// ctx: { req, res, url, path, method, db, auth, secrets, send, need, identify, readJson,
//        sameOrigin, baseUrl, HttpError }
//   need(identify(req), 'read' | 'write' | 'owner') throws 401/403 unless the caller has that access.
//   send(res, status, body, headers) answers with JSON (or a string as given).
export async function handle(ctx) {
  return false;
}
