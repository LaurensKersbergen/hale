import { DAILY_METRICS, METRICS } from './metrics.js';

// Served for agents that take an OpenAPI schema instead of MCP (for example custom GPT
// actions), and for anyone writing a source: the three read endpoints and the one that receives.
export function openapi(baseUrl) {
  const ok = (description) => ({ 200: { description, content: { 'application/json': { schema: { type: 'object' } } } } });
  return {
    openapi: '3.1.0',
    info: {
      title: 'Vitals',
      version: '1.0.0',
      description: "The owner's health data, limited to four longevity pillars: sleep, cardio, strength and recovery.",
    },
    servers: [{ url: baseUrl }],
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, schemas: {} },
    security: [{ bearer: [] }],
    paths: {
      '/ingest': {
        post: {
          operationId: 'sendMeasurements',
          summary: 'Send measurements from any source. Needs a send key, which can only write. Sending the same period again replaces it.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    samples: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['metric', 'start', 'value'],
                        properties: {
                          metric: { type: 'string', enum: Object.keys(METRICS), description: `Units: ${Object.entries(METRICS).filter(([, m]) => m.unit).map(([k, m]) => `${k} in ${m.unit}`).join(', ')}.` },
                          start: { type: 'string', format: 'date-time', description: 'ISO 8601 with the local UTC offset, e.g. 2026-11-27T07:12:33+01:00.' },
                          end: { type: 'string', format: 'date-time', description: 'Required for sleep, steps and exercise_min: the period the value covers.' },
                          value: { description: 'A number. For sleep: the stage of the period, one of inbed, asleep, awake, core, deep, rem.' },
                          source: { type: 'string', description: 'The device or app that measured it.' },
                        },
                      },
                    },
                    workouts: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['type', 'start', 'end'],
                        properties: {
                          type: { type: 'string', description: 'For example Running, or Traditional Strength Training. A type with "strength" in it counts as strength training.' },
                          start: { type: 'string', format: 'date-time' },
                          end: { type: 'string', format: 'date-time' },
                          source: { type: 'string' },
                        },
                      },
                    },
                  },
                },
                example: {
                  samples: [
                    { metric: 'steps', start: '2026-11-27T08:00:00+01:00', end: '2026-11-27T09:00:00+01:00', value: 1240, source: 'Garmin' },
                    { metric: 'sleep', start: '2026-11-26T23:10:00+01:00', end: '2026-11-27T00:40:00+01:00', value: 'deep', source: 'Oura' },
                    { metric: 'hrv', start: '2026-11-27T06:30:00+01:00', value: 62 },
                  ],
                  workouts: [{ type: 'Traditional Strength Training', start: '2026-11-27T17:00:00+01:00', end: '2026-11-27T17:50:00+01:00' }],
                },
              },
            },
          },
          responses: ok('What was received, and warnings about anything that was skipped.'),
        },
      },
      '/api/briefing': {
        get: {
          operationId: 'getLongevityBriefing',
          summary: 'Where the owner stands on the four longevity pillars (sleep, cardio, strength, recovery) against targets, with the actions that matter most today. Call this first.',
          parameters: [{ name: 'date', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD, defaults to today.' }],
          responses: ok('Briefing with focus actions, pillar status and a ready-to-read text version.'),
        },
      },
      '/api/metrics': {
        get: {
          operationId: 'getMetrics',
          summary: 'Daily values, or weekly/monthly per-day averages, for the selected metrics.',
          parameters: [
            { name: 'metrics', in: 'query', required: false, schema: { type: 'string' }, description: `Comma-separated. Any of: ${DAILY_METRICS.join(', ')}. Defaults to all.` },
            { name: 'days', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 1100 }, description: 'Days back from the end date. Default 14.' },
            { name: 'group', in: 'query', required: false, schema: { type: 'string', enum: ['day', 'week', 'month'] } },
            { name: 'end', in: 'query', required: false, schema: { type: 'string' }, description: 'YYYY-MM-DD, defaults to today.' },
          ],
          responses: ok('Table of values.'),
        },
      },
      '/api/workouts': {
        get: {
          operationId: 'getWorkouts',
          summary: 'Recorded workouts with type, duration and whether they count as strength training.',
          parameters: [{ name: 'days', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 1100 }, description: 'Days back from today. Default 14.' }],
          responses: ok('List of workouts.'),
        },
      },
    },
  };
}
