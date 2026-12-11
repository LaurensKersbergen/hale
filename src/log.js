// One place that writes to the log. Plain lines by default; with LOG_FORMAT=json every line is
// one JSON object, which is what a log collector wants. Nothing here ever receives a key, a
// token or a health value: callers pass counts, names and durations.
const asJson = () => process.env.LOG_FORMAT === 'json';

export function log(level, message, fields = {}) {
  const out = level === 'error' || level === 'warn' ? console.error : console.log;
  if (asJson()) return out(JSON.stringify({ time: new Date().toISOString(), level, message, ...fields }));
  const extra = Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(' ');
  out(`${level === 'info' ? '' : `[${level}] `}${message}${extra ? ` (${extra})` : ''}`);
}

export const info = (message, fields) => log('info', message, fields);
export const warn = (message, fields) => log('warn', message, fields);
export const error = (message, fields) => log('error', message, fields);
