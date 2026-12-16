import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCommunicationService } from '../src/core/communication/communicationService.js';

function serviceAnswering(stdout) {
  return createCommunicationService({
    grants: ['kin:read'],
    workshopClient: { execute: async () => ({ ok: true, stdout }) },
  });
}

async function ask(stdout) {
  return serviceAnswering(stdout).sendAsk({ kinId: 'kin-1', askQuestion: 'Needs check', responseFormat: 'json' });
}

test('an Ask answer is read as JSON in the forms a companion writes it', async () => {
  const cases = [
    ['{"a":1}', { a: 1 }],
    ['Sure!\n```json\n{"a":1}\n```', { a: 1 }],
    ['Here: {"a": {"b": "}"}} hope that helps', { a: { b: '}' } }],
    // Two objects: the first that parses wins.
    ['x {"a":1} y {"b":2}', { a: 1 }],
    ['{"a":1}}', { a: 1 }],
    ['{oops} then {"a":"x\\"}"}', { a: 'x"}' }],
  ];
  for (const [stdout, expected] of cases) {
    const result = await ask(stdout);
    assert.equal(result.status, 'completed', stdout);
    assert.deepEqual(result.askResponse, expected, stdout);
  }
});

test('an Ask answer without JSON fails as an invalid or empty response', async () => {
  assert.equal((await ask('I am not sure.')).error.code, 'INVALID_RESPONSE');
  assert.equal((await ask('{ never closed')).error.code, 'INVALID_RESPONSE');
  assert.equal((await ask('   ')).error.code, 'EMPTY_RESPONSE');
});

test('a huge answer of unbalanced braces is rejected quickly', async () => {
  const started = performance.now();
  const result = await ask('{'.repeat(1_000_000));
  assert.equal(result.error.code, 'INVALID_RESPONSE');
  assert.ok(performance.now() - started < 1000);
});

test('the service offers only the channels the app uses', () => {
  const service = serviceAnswering('');
  assert.deepEqual(Object.keys(service).sort(), ['retractTell', 'sendAsk', 'sendTell']);
});

test('a text starting with "-" is never passed to the CLI as an option', async () => {
  const calls = [];
  const service = createCommunicationService({
    grants: ['kin:read'],
    workshopClient: { execute: async (args) => { calls.push(args); return { ok: true, stdout: '' }; } },
  });
  assert.equal((await service.sendTell({ kinId: 'kin-1', tellKey: 'needs.energy', tellText: '--kin other', ttlHours: 1 })).error.code, 'INVALID_INPUT');
  assert.equal((await service.sendAsk({ kinId: '--help', askQuestion: 'Q' })).error.code, 'KIN_NOT_FOUND');
  assert.equal(calls.length, 0);
});
