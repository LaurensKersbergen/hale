// An agent is drawn as the app it is: every app of the connect guide has a mark, names are
// matched most particular first, and an app that is not known gets its first letter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MARKS, letterOf, markOf } from '../public/agent-marks.js';
import { APPS } from '../public/agents.js';

test('the names apps sign in with get their own mark', () => {
  const named = {
    ChatGPT: 'chatgpt', 'OpenAI Codex': 'codex', Claude: 'claude', 'Claude Code': 'claude-code', 'claude-code (my-laptop)': 'claude-code',
    Grok: 'grok', 'Grok Bot': 'grok-bot', xAI: 'grok', Perplexity: 'perplexity', 'Le Chat': 'mistral', 'Gemini CLI': 'gemini',
    Cursor: 'cursor', 'Visual Studio Code': 'github-copilot', 'GitHub Copilot CLI': 'github-copilot', 'Microsoft Copilot': 'copilot',
    Windsurf: 'windsurf', Zed: 'zed', Raycast: 'raycast', 'LM Studio': 'lmstudio', Goose: 'goose', 'Meta AI': 'meta-ai', Dot: 'chatgpt', 'Dot (iPhone)': 'chatgpt',
  };
  for (const [name, id] of Object.entries(named)) assert.equal(markOf(name), id, name);
  // A word inside another word is not the app.
  for (const name of ['Amazed', 'Mongoose', 'Polka dot', 'Dotty', '', null, undefined]) assert.equal(markOf(name), null, String(name));
});

test('every app of the connect guide has a mark, and every mark can be drawn', () => {
  for (const app of APPS) assert.ok(MARKS[markOf(app.name)], `${app.name} has no mark`);
  for (const [id, paths] of Object.entries(MARKS)) {
    assert.ok(paths.length, id);
    for (const [d, opacity] of paths) {
      assert.match(d, /^[Mm][\d\s.,a-zA-Z-]+$/, `${id} is path data only`);
      assert.ok(opacity === undefined || (opacity > 0 && opacity < 1), id);
    }
  }
});

test('an app without a mark gets the first letter of its name', () => {
  assert.equal(letterOf('Dot'), 'D');
  assert.equal(letterOf('  my agent'), 'M');
  assert.equal(letterOf('✨ émile'), 'É');
  assert.equal(letterOf('…'), '');
  assert.equal(letterOf(null), '');
});
