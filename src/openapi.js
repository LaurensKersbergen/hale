import { DAILY_METRICS } from './metrics.js';

// Served for agents that take an OpenAPI schema instead of MCP (for example
// custom GPT actions). Only the read-only endpoints are described.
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
