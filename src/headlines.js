import { goalOf, hm, leadOf, metric, minutesFromHeart, nightLead, pillarLead, withUnit, writerFor } from '../public/metrics.js';
import { placeIn } from '../public/trend.js';
import { buildBriefing } from './briefing.js';
import { newestNight } from './nights.js';
import { addDays } from './time.js';

// The one number that stands for a kind of reading, ready to be said: what an agent tells, what
// another app shows and what the page opens its chart with. The pillars come from the briefing,
// the other kinds are counted here in the same way.
//   types       [{ code, unit, agg, last_day }]
//   daysOf      (code, from, to) => [{ day, value }], the values per day of a kind
// Gives a Map of code to { value, unit, period, day, target, usual, text }.
export function headlines(db, types, daysOf) {
  const briefing = buildBriefing(db);
  const end = briefing.as_of;
  const out = new Map();
  for (const type of types) {
    const code = type.code === 'sleep_min' ? 'sleep' : type.code;
    let lead = pillarLead(code, briefing);
    if (!lead && code === 'sleep') continue;
    if (!lead) {
      const n = newestNight(db, code, end);
      lead = n && nightLead(n.v, n.day, n.lo, n.hi);
    }
    if (!lead) {
      const m = metric(code, type);
      const points = (from, to) => daysOf(code, from, to).map((r) => ({ t: Date.parse(r.day), v: r.value }));
      const until = type.last_day && type.last_day < end ? type.last_day : end;
      lead = leadOf(m, points(addDays(end, -7), end), Date.parse(end)) || leadOf(m, points(until, until), Date.parse(end));
    }
    if (lead) out.set(type.code, headline(code, type, lead, briefing));
  }
  return out;
}

function headline(code, type, lead, briefing) {
  const m = metric(code, type);
  const day = lead.t == null ? null : new Date(lead.t).toISOString().slice(0, 10);
  const goal = goalOf(code, briefing.targets);
  const { usual } = lead;
  const sleep = code === 'sleep';
  const perDay = lead.period === 'average_7d' && m.adds;
  const write = writerFor(m, [lead.v * m.scale]);
  const number = sleep ? hm(lead.v) : withUnit(write(lead.v * m.scale), m.unit);
  // Days ago there is nothing newer to count, so the period says where it ends.
  const until = briefing.stopped ? ` up to ${briefing.as_of}` : '';
  const when = {
    average_7d: `7-day average${until || (m.adds ? ', without today' : '')}`,
    total_7d: `total of ${until ? `the 7 days${until}` : 'the last 7 days'}`,
    latest: day === briefing.date ? (m.adds ? 'today so far' : 'latest, today') : `latest, ${day}`,
  }[lead.period];
  const facts = sleep && briefing.pillars.find((p) => p.id === 'sleep').facts;
  const place = usual && placeIn(lead.v, usual);
  const said = usual && `${place === 'in' ? 'usual' : `${place} usual`} ${write(usual.lo * m.scale)}–${write(usual.hi * m.scale)}`;
  const heart = code === 'exercise_min' && minutesFromHeart(briefing) ? ', counted from heart rate as intensity_min' : '';
  const target = goal ? `, target ${goal.text}${goal.week ? ' in 7 days' : ''}` : lead.aim ? `, target ${withUnit(`${write(lead.aim.lo)}–${write(lead.aim.hi)}`, m.unit)}` : said ? `, ${said}` : '';
  return {
    value: Number(lead.v.toFixed(m.exact)),
    unit: sleep ? 'min' : type.unit,
    period: lead.period,
    day,
    target: goal ? goal.v : null,
    ...(lead.aim ? { target_range: { low: lead.aim.lo, high: lead.aim.hi } } : {}),
    usual: usual ? { low: usual.lo, high: usual.hi } : null,
    text: lead.period === 'night' ? night() : `${number}${perDay ? ' a day' : ''} (${when}${heart}${target || ''})`,
  };

  // "48 ms last night (below usual 55–68)", "5h52 last night (target 7h, 7-day average 6h19)".
  function night() {
    const more = [goal && `target ${goal.text}`, sleep && `7-day average ${hm(facts.avg_7d_min)}${facts.naps_7d_min ? ' with naps' : ''}`, said].filter(Boolean).join(', ');
    return `${number} ${day === briefing.date ? 'last night' : `in the night of ${day}`}${more ? ` (${more})` : ''}`;
  }
}
