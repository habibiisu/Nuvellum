// The Telegram webhook handler, exercised with a stubbed fetch: no network, no secrets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTelegramHandler } from '../api/telegram.js';
import { PERSONA, MODEL, FALLBACK_MODELS, GREETING, RESET_REPLY, FAILURE_REPLY } from '../scripts/lib/telegram/persona.mjs';

const ENV = { TELEGRAM_BOT_TOKEN: 'test-token', TELEGRAM_WEBHOOK_SECRET: 'test-secret', GEMINI_API_KEY: 'test-key' };
const SECRET_HEADER = { 'x-telegram-bot-api-secret-token': 'test-secret' };

function stubs({ gemini = 'Hello from the model.', geminiStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (String(url).includes('generativelanguage')) {
      if (geminiStatus !== 200) return new Response(JSON.stringify({ error: { message: 'nope' } }), { status: geminiStatus });
      return new Response(JSON.stringify({
        id: 'int_1',
        status: 'completed',
        steps: [{ type: 'model_output', content: [{ type: 'text', text: gemini }] }]
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (String(url).includes('sendMessage')) return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    return new Response('{}', { status: 200 });
  };
  return { fetchImpl, calls, sent: () => calls.filter((c) => String(c.url).includes('sendMessage')).map((c) => c.body.text) };
}

function post(handler, update, headers = SECRET_HEADER) {
  return handler(new Request('https://example.test/api/telegram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(update)
  }));
}

const textUpdate = (id, text) => ({ update_id: id, message: { message_id: id, chat: { id: 42, type: 'private' }, text } });

test('rejects anything that is not a POST', async () => {
  const handler = createTelegramHandler({ env: ENV, fetchImpl: stubs().fetchImpl });
  const res = await handler(new Request('https://example.test/api/telegram'));
  assert.equal(res.status, 405);
});

test('rejects a request without the Telegram secret header', async () => {
  const { fetchImpl, sent } = stubs();
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  const res = await post(handler, textUpdate(1, 'hi'), {});
  assert.equal(res.status, 403);
  assert.deepEqual(sent(), []);
});

test('rejects a wrong secret and an unconfigured endpoint', async () => {
  const handler = createTelegramHandler({ env: ENV, fetchImpl: stubs().fetchImpl });
  assert.equal((await post(handler, textUpdate(1, 'hi'), { 'x-telegram-bot-api-secret-token': 'wrong' })).status, 403);

  const bare = createTelegramHandler({ env: { TELEGRAM_WEBHOOK_SECRET: 'test-secret' }, fetchImpl: stubs().fetchImpl });
  assert.equal((await post(bare, textUpdate(1, 'hi'))).status, 503);
});

test('answers a normal message with the model text, using the persona', async () => {
  const { fetchImpl, calls, sent } = stubs({ gemini: 'Four.' });
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  assert.equal((await post(handler, textUpdate(1, 'What is 2+2?'))).status, 200);
  const model = calls.find((c) => c.url.includes('generativelanguage'));
  assert.equal(model.body.system_instruction, PERSONA);
  assert.equal(model.body.store, false);
  assert.deepEqual(model.body.input, [{ type: 'user_input', content: [{ type: 'text', text: 'What is 2+2?' }] }]);
  assert.deepEqual(sent(), ['Four.']);
});

test('keeps a rolling window of the conversation per chat', async () => {
  const { fetchImpl, calls } = stubs({ gemini: 'Paris.' });
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(1, 'Capital of France?'));
  await post(handler, textUpdate(2, 'And of Italy?'));
  const last = calls.filter((c) => c.url.includes('generativelanguage')).pop();
  assert.deepEqual(last.body.input.map((s) => s.type), ['user_input', 'model_output', 'user_input']);
  assert.equal(last.body.input[1].content[0].text, 'Paris.');
});

test('/start and /reset clear the window and reply', async () => {
  const { fetchImpl, calls, sent } = stubs();
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(1, 'hello'));
  await post(handler, textUpdate(2, '/reset'));
  assert.equal(sent().pop(), RESET_REPLY);
  await post(handler, textUpdate(3, '/start@nuvellum_bot'));
  assert.equal(sent().pop(), GREETING);
  await post(handler, textUpdate(4, 'fresh start'));
  const last = calls.filter((c) => c.url.includes('generativelanguage')).pop();
  assert.equal(last.body.input.length, 1, 'history was cleared before this message');
});

test('non-text messages get one line and no model call', async () => {
  const { fetchImpl, calls, sent } = stubs();
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, { update_id: 9, message: { message_id: 9, chat: { id: 42 }, photo: [{ file_id: 'x' }] } });
  await post(handler, { update_id: 10, edited_message: { message_id: 10, chat: { id: 42 }, text: 'edited' } });
  assert.equal(sent().length, 1);
  assert.equal(calls.filter((c) => c.url.includes('generativelanguage')).length, 0);
});

test('a model failure answers instead of staying silent', async () => {
  const { fetchImpl, sent } = stubs({ geminiStatus: 500 });
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  assert.equal((await post(handler, textUpdate(1, 'hi'))).status, 200);
  assert.deepEqual(sent(), [FAILURE_REPLY]);
});

test('a retried update is answered once', async () => {
  const { fetchImpl, sent } = stubs();
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(7, 'hello'));
  await post(handler, textUpdate(7, 'hello'));
  assert.equal(sent().length, 1);
});

test('a busy model falls through to the next one instead of apologising', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (String(url).includes('generativelanguage')) {
      if (body.model === MODEL) {
        return new Response(JSON.stringify({ error: { message: 'high demand', code: 'service_unavailable' } }), { status: 503 });
      }
      return new Response(JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'From the fallback.' }] }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(21, 'hello'));
  const models = calls.filter((c) => c.url.includes('generativelanguage')).map((c) => c.body.model);
  assert.deepEqual(models, [MODEL, FALLBACK_MODELS[0]]);
  const sent = calls.filter((c) => String(c.url).includes('sendMessage')).map((c) => c.body.text);
  assert.deepEqual(sent, ['From the fallback.']);
});

test('a request the model rejects outright is not retried', async () => {
  const { fetchImpl, calls, sent } = stubs({ geminiStatus: 400 });
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(22, 'hello'));
  assert.equal(calls.filter((c) => c.url.includes('generativelanguage')).length, 1);
  assert.deepEqual(sent(), [FAILURE_REPLY]);
});

test('a model that times out falls through to the next one', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    if (String(url).includes('generativelanguage')) {
      if (body.model === MODEL) {
        const abort = new Error('The operation was aborted due to timeout');
        abort.name = 'TimeoutError';
        throw abort;
      }
      return new Response(JSON.stringify({ status: 'completed', steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Answered by the second model.' }] }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const handler = createTelegramHandler({ env: ENV, fetchImpl });
  await post(handler, textUpdate(31, 'hello'));
  const models = calls.filter((c) => c.url.includes('generativelanguage')).map((c) => c.body.model);
  assert.deepEqual(models, [MODEL, FALLBACK_MODELS[0]]);
  const sent = calls.filter((c) => String(c.url).includes('sendMessage')).map((c) => c.body.text);
  assert.deepEqual(sent, ['Answered by the second model.']);
});
