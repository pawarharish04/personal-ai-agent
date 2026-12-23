const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { extractFacts, scoreFact } = require('../src/memory/extract');
const { validateParams } = require('../src/tools/validate');
const { redactParams, assertPublicUrl, isPrivateHost } = require('../src/security/redact');
const { Workspace } = require('../src/workspace/workspace');

test('memory extraction learns durable facts', () => {
  const facts = extractFacts('My name is Harish and I live in Pune. Remember that my interview is Thursday morning');
  const keys = facts.map(f => f.category + '/' + f.key);
  assert.ok(keys.includes('person/name'));
  assert.ok(keys.includes('person/city'));
  assert.ok(facts.some(f => f.value.includes('Thursday')));
});

test('memory extraction ignores empty text', () => {
  assert.deepStrictEqual(extractFacts(''), []);
  assert.deepStrictEqual(extractFacts('hello there'), []);
});

test('fact scoring ranks relevant facts higher', () => {
  const a = { category: 'goal', key: 'interview', value: 'Interview Thursday', confidence: 0.9 };
  const b = { category: 'preference', key: 'food', value: 'likes pizza', confidence: 0.9 };
  assert.ok(scoreFact(a, 'when is my interview') > scoreFact(b, 'when is my interview'));
});

test('tool param validation catches missing and mistyped params', () => {
  const schema = { input_schema: { properties: { to: { type: 'string' }, count: { type: 'number' } }, required: ['to'] } };
  assert.strictEqual(validateParams(schema, { to: 'a@b.c', count: 2 }).valid, true);
  assert.strictEqual(validateParams(schema, { count: 2 }).valid, false);
  assert.strictEqual(validateParams(schema, { to: 'a@b.c', count: 'two' }).valid, false);
});

test('audit redaction hides sensitive values', () => {
  const out = redactParams({ to: 'a@b.c', body: 'secret email body', api_key: 'xyz' });
  assert.strictEqual(out.to, 'a@b.c');
  assert.ok(out.body.startsWith('[redacted'));
  assert.ok(out.api_key.startsWith('[redacted'));
});

test('SSRF guard blocks private addresses, allows public', () => {
  assert.strictEqual(isPrivateHost('localhost'), true);
  assert.strictEqual(isPrivateHost('169.254.169.254'), true);
  assert.strictEqual(isPrivateHost('192.168.1.1'), true);
  assert.strictEqual(isPrivateHost('example.com'), false);
  assert.throws(() => assertPublicUrl('http://localhost:8080/admin'));
  assert.throws(() => assertPublicUrl('file:///etc/passwd'));
  assert.strictEqual(assertPublicUrl('https://example.com/page'), 'https://example.com/page');
});

test('workspace jail blocks traversal and round-trips files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ws-'));
  const ws = new Workspace(dir);
  ws.write('notes/hello.md', '# Hello interview prep');
  assert.strictEqual(ws.read('notes/hello.md').content, '# Hello interview prep');
  assert.ok(ws.search('interview').hits.length >= 1);
  assert.ok(ws.list('.').some(e => e.name === 'notes'));
  assert.throws(() => ws.read('../outside.txt'));
  assert.throws(() => ws.write('../../evil.txt', 'x'));
});

test('terminal blocks destructive commands', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-ws-'));
  const ws = new Workspace(dir);
  const blocked = await ws.runCommand('rm -rf /');
  assert.strictEqual(blocked.ok, false);
  const ok = await ws.runCommand('echo hello-agent');
  assert.strictEqual(ok.ok, true);
  assert.ok(ok.output.includes('hello-agent'));
});
