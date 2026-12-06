import assert from 'node:assert/strict';
import worker from '../worker.js';

const env = {
  SYNC_SECRET: 'test-secret',
  AI: {
    run: async (model, input) => {
      assert.equal(model, '@cf/google/gemma-4-26b-a4b-it');
      assert.ok(Array.isArray(input.messages));
      return { choices: [{ message: { content: 'Analisis uji SAMOEDRA AI.' } }] };
    }
  }
};
const makeRequest = (body, token = 'test-secret') => new Request('https://example.test/api/ai', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
  body: JSON.stringify(body)
});

const unauthorized = await worker.fetch(makeRequest({ question: 'Halo', context: {} }, 'wrong'), env, {});
assert.equal(unauthorized.status, 401);

const invalid = await worker.fetch(makeRequest({ question: '', context: {} }), env, {});
assert.equal(invalid.status, 400);

const success = await worker.fetch(makeRequest({
  question: 'Bagaimana kondisi bisnis?',
  history: [],
  context: { overview: { totalSales: 100000 } }
}), env, {});
assert.equal(success.status, 200);
const payload = await success.json();
assert.equal(payload.answer, 'Analisis uji SAMOEDRA AI.');

const noBinding = await worker.fetch(makeRequest({
  question: 'Halo', context: { overview: {} }
}), { SYNC_SECRET: 'test-secret' }, {});
assert.equal(noBinding.status, 503);

console.log('SAMOEDRA AI Worker tests passed.');
