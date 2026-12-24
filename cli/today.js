// "today", "week" and "workout": the data as a person reads it in a terminal. The numbers are
// those of the briefing, so they are the same here, on the page and in what an agent tells.
import { hm, hoursText, num as number } from '../public/metrics.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LABEL = { on_track: 'on track', attention: 'needs attention', off_track: 'off track', no_data: 'no data' };
const COLOUR = { on_track: 32, attention: 33, off_track: 31 };
const BARS = '▁▂▃▄▅▆▇█';

const addDays = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const written = (day, options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options }).format(new Date(day)).replace(',', '');
const longDay = (day) => written(day, { weekday: 'long', day: 'numeric', month: 'long', ...(day.slice(0, 4) === String(new Date().getFullYear()) ? {} : { year: 'numeric' }) });
const capital = (text) => text.replace(/^./, (c) => c.toUpperCase());

// Breaks a text into lines that fit, each with the same space in front.
function wrap(text, width, indent) {
  const lines = [''];
  for (const word of text.split(' ')) {
    if (lines.at(-1) && lines.at(-1).length + 1 + word.length > width) lines.push('');
    lines[lines.length - 1] += (lines.at(-1) ? ' ' : '') + word;
  }
  return lines.join(`\n${' '.repeat(indent)}`);
}

// A line of bars, the lowest value at the bottom.
export function bars(values) {
  const known = values.filter((v) => v != null);
  const [low, high] = [Math.min(...known), Math.max(...known)];
  return values.map((v) => (v == null ? ' ' : BARS[high === low ? 3 : Math.round(((v - low) / (high - low)) * (BARS.length - 1))])).join('');
}

export default function commands(h) {
  const colours = process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
  const paint = (code, text) => (colours && code ? `\x1b[${code}m${text}\x1b[0m` : text);
  const bold = (text) => paint(1, text);
  const width = Math.min(process.stdout.columns || 90, 90);

  const dayGiven = (usage) => {
    if (h.rest.length > 1 || (h.rest[0] && !DAY.test(h.rest[0]))) h.fail(`Usage: node hale ${usage} [YYYY-MM-DD]`);
    return h.rest[0];
  };
  const briefingOf = (date) => h.api(`/api/briefing${date ? `?date=${date}` : ''}`);
  const nothingYet = (b) => b.last_sync == null;
  const START = 'There is no health data yet. "node hale pair" connects your iPhone, and "node hale import export.zip" loads an export from the Health app.';

  // What the numbers of seven days come down to, from the briefing on the last of them.
  const sums = (b) => {
    const f = Object.assign({}, ...b.pillars.map((p) => (p.status === 'no_data' ? {} : p.facts)));
    return {
      sleep_min: f.avg_7d_min ?? null,
      steps: f.steps_avg_7d ?? null,
      active_min: f.exercise_min_7d ?? null,
      resting_hr: f.resting_hr_7d ?? null,
      hrv: f.hrv_7d_ms ?? null,
      strength_days: b.pillars.find((p) => p.id === 'strength')?.facts?.last_7d_days ?? null,
    };
  };

  // One workout with everything known about it.
  const describe = (w) => {
    const d = w.details ?? {};
    const heart = w.heart ?? {};
    const clock = (seconds) => {
      const [hours, minutes] = w.start_time.split(':').map(Number);
      const at = (hours * 60 + minutes + Math.round(seconds / 60)) % 1440;
      return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`;
    };
    const km = d.distance_m / 1000;
    const minutes = (w.end - w.start) / 60;
    const pace = () => {
      if (!(km >= 0.1) || !(minutes > 0)) return '';
      if (/cycl|bik|skat|ski|row/i.test(w.type)) return `, ${number(km / (minutes / 60), 1)} km/h`;
      if (!/run|walk|hik/i.test(w.type)) return '';
      const seconds = Math.round((minutes * 60) / km);
      return `, ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} per km`;
    };
    const beats = [heart.avg_hr != null && `${Math.round(heart.avg_hr)} bpm on average`, heart.max_hr != null && `${Math.round(heart.max_hr)} at most`].filter(Boolean).join(', ');
    const curve = heart.curve?.length > 2 ? heart.curve : null;
    const rows = [
      ['Time', `${w.start_time} to ${clock(w.end - w.start)}, ${w.minutes} min`],
      ...(Number.isFinite(d.distance_m) ? [['Distance', km < 1 ? `${number(d.distance_m)} m${pace()}` : `${number(km, 2)} km${pace()}`]] : []),
      ...(Number.isFinite(d.elevation_m) ? [['Climbed', `${number(d.elevation_m)} m`]] : []),
      ...(Number.isFinite(d.energy_kcal) ? [['Energy', `${number(d.energy_kcal)} kcal`]] : []),
      ['Heart rate', beats || 'no readings'],
      ...(curve ? [['', `${bars(curve.map(([, v]) => v))}  ${Math.min(...curve.map(([, v]) => v))}–${Math.max(...curve.map(([, v]) => v))} bpm`]] : []),
      ...(heart.moderate_min != null ? [['Effort', `${heart.moderate_min} min moderate, ${heart.vigorous_min} min vigorous, of a maximum of ${Math.round(heart.max_hr_used)} bpm`]] : []),
      ...(w.strength ? [['Counts as', 'strength training']] : []),
      ['From', w.source || 'unknown'],
    ];
    return `${bold(`${w.type}, ${longDay(w.day)}`)}\n\n${h.table(rows)}`;
  };

  return {
    usage: `  today [YYYY-MM-DD]          where you stand on sleep, cardio, strength and recovery, and what
                              to do today, written for a person. --json is the same answer
                              as "briefing --json"
  week [YYYY-MM-DD]           the last 7 days (or the 7 up to a day): sleep, steps, active
                              minutes, resting heart rate, HRV and workouts per day, with the
                              week before and your targets
  workout [day] [type]        one workout in detail: distance, pace, energy and heart rate.
                              Without a day the last one; with a day every one of that day;
                              with a type, such as running, the last of that type`,
    commands: {
      async today() {
        const b = await briefingOf(dayGiven('today'));
        if (h.asJson) return console.log(JSON.stringify(b));
        if (nothingYet(b)) return console.log(START);
        const synced = `last sync ${h.ago(Date.parse(b.last_sync) / 1000)}`;
        console.log(`${bold(longDay(b.date))} · ${synced}`);
        if (b.note) console.log(wrap(capital(b.note), width, 0));
        if (b.focus.length) console.log(`\n${bold('What to do')}\n${b.focus.map((f, i) => `  ${i + 1}. ${wrap(f, width - 5, 5)}`).join('\n')}`);
        for (const p of b.pillars) {
          console.log(`\n${bold(p.name)}${LABEL[p.status] ? ` · ${paint(COLOUR[p.status], LABEL[p.status])}` : ''}`);
          for (const part of p.summary.split('; ')) console.log(`  ${wrap(capital(part), width - 2, 4)}`);
        }
      },

      async week() {
        const now = await briefingOf(dayGiven('week'));
        // Without data there is nothing to put in a table; --json still answers in its own shape.
        if (nothingYet(now) && !h.asJson) return console.log(START);
        const to = now.as_of;
        const from = addDays(to, -6);
        const facts = Object.assign({}, ...now.pillars.map((p) => p.facts));
        const hrv = facts.hrv_kind === 'rmssd' ? 'hrv_rmssd' : 'hrv';
        const active = facts.exercise_min_from === 'heart_rate' ? 'intensity_min' : 'exercise_min';
        const period = `from=${from}&to=${to}`;
        const [before, table, { nights }, { workouts }] = await Promise.all([
          briefingOf(addDays(to, -7)),
          h.api(`/api/metrics?end=${to}&days=7&metrics=steps,resting_hr,${active},${hrv}`),
          h.api(`/api/sleep?${period}`),
          h.api(`/api/workouts?${period}`),
        ]);
        const days = Array.from({ length: 7 }, (_, i) => {
          const day = addDays(from, i);
          const row = table.rows.find((r) => r.day === day) ?? {};
          const night = nights.find((n) => n.day === day);
          return {
            day,
            sleep_min: night?.night_min ?? null,
            steps: row.steps ?? null,
            active_min: row[active] ?? null,
            resting_hr: row.resting_hr ?? null,
            hrv: row[hrv] ?? null,
            workouts: workouts.filter((w) => w.day === day).map((w) => ({ type: w.type, minutes: w.minutes, strength: w.strength })),
          };
        });
        // The week before counts only when that week has data: a briefing of a day without any
        // looks back to the last day that has.
        // A week without a single number is one before the archive, not one without training.
        const had = sums(before);
        const measured = [had.sleep_min, had.steps, had.active_min, had.resting_hr, had.hrv, had.strength_days || null].some((v) => v != null);
        const earlier = measured && before.as_of >= addDays(to, -13) ? had : sums({ pillars: [] });
        const week = { from, to, days, this_week: sums(now), week_before: earlier, targets: now.targets };
        if (h.asJson) return console.log(JSON.stringify(week));

        const going = to === now.date && (!h.rest[0] || h.rest[0] === new Date().toLocaleDateString('sv-SE'));
        const show = (v, write = number) => (v == null ? '–' : write(v));
        const cells = (r) => [show(r.sleep_min, hm), show(r.steps), show(r.active_min), show(r.resting_hr), show(r.hrv)];
        const t = now.targets;
        const strength = (n) => (n == null ? '' : `${h.plural(n, 'strength day')}`);
        const rows = [
          ['', 'Sleep', 'Steps', 'Active min', 'Resting HR', 'HRV', 'Workouts'],
          ...days.map((d) => {
            const c = cells(d);
            if (going && d.day === to && d.steps != null) c[1] += '*';
            return [written(d.day, { weekday: 'short', day: 'numeric', month: 'short' }), ...c, d.workouts.map((w) => `${w.type} ${w.minutes} min`).join(', ')];
          }),
          null,
          ['7 days', ...cells(week.this_week), strength(week.this_week.strength_days)],
          ['Week before', ...cells(earlier), strength(earlier.strength_days)],
          ['Target', hoursText(t.sleep_hours), number(t.steps), number(t.aerobic_min_week), '', '', strength(t.strength_days_week)],
        ];
        const widths = rows[0].map((_, i) => Math.max(...rows.filter(Boolean).map((r) => r[i].replace(/\*$/, '').length)));
        // A star hangs outside its column, so the numbers stay under each other.
        const line = (r) => `  ${r.map((c, i) => (i === 0 || i === 6 ? c.padEnd(widths[i]) : `${c.replace(/\*$/, '').padStart(widths[i])}${c.endsWith('*') ? '*' : ' '}`)).join('  ')}`.trimEnd();
        console.log(`${bold(`${longDay(from)} to ${longDay(to)}`)}\n`);
        for (const [i, r] of rows.entries()) console.log(r ? (i === 0 || i === 9 ? bold(line(r)) : line(r)) : '');
        console.log(`\n  ${wrap(`Active minutes are the total of 7 days, the rest is the average of a day.${going ? ' * Steps so far; today is not in the average.' : ''}${facts.naps_7d_min ? ' Average sleep counts naps.' : ''} HRV is in ms.`, width - 2, 2)}`);
      },

      async workout() {
        const day = h.rest.find((x) => DAY.test(x));
        const type = h.rest.filter((x) => x !== day).join(' ').toLowerCase();
        const detail = (w) => h.api(`/api/workouts/detail?start=${w.start}&type=${encodeURIComponent(w.type)}`);
        const listed = (period) => h.api(`/api/workouts?${period}`).then((r) => r.workouts);
        const fit = (w) => w.type.toLowerCase().includes(type);
        // The heart rate of years of workouts is a lot of work for the server, so it is asked for
        // the day it is about only.
        const all = await listed(day ? `from=${day}&to=${day}` : 'days=1100');
        const on = day ?? all.findLast(fit)?.day;
        const fits = on ? (await listed(`from=${on}&to=${on}&details=true`)).filter(fit) : [];
        const chosen = day ? fits : fits.slice(-1);
        if (chosen.length === 0) {
          if (!day && !all.length) h.fail('There are no workouts yet.');
          const kinds = [...new Set(all.map((w) => w.type))];
          h.fail(`There is no ${type ? `workout like "${type}"` : 'workout'}${day ? ` on ${day}` : ''}.${type && kinds.length ? ` There is: ${kinds.join(', ')}.` : ' "node hale workouts days=90" lists them.'}`);
        }
        const list = await Promise.all(chosen.map(detail));
        if (h.asJson) return console.log(JSON.stringify({ workouts: list }));
        console.log(list.map(describe).join('\n\n'));
      },
    },
  };
}
