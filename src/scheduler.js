// Work Hale does by itself on a clock, such as fetching from a provider every hour.
// It runs inside the server: a volume belongs to one service, so a separate cron service
// could not reach the database.
export function startScheduler({ db, secrets, log = console.log }) {
  return { stop() {} };
}
