// Nuvellum Telegram assistant — the webhook Telegram calls for every message.
//
// The bot's voice lives in ONE place: scripts/lib/telegram/persona.mjs.
// This file is only plumbing: prove the caller is Telegram, keep a short window
// of recent messages per chat, ask Gemini, send the answer back.
//
// Environment (Vercel → Project → Settings → Environment Variables; never in the repo):
//   TELEGRAM_BOT_TOKEN       BotFather token for the bot
//   TELEGRAM_WEBHOOK_SECRET  random string, also passed to setWebhook as secret_token
//   GEMINI_API_KEY           Google AI Studio key
//   GEMINI_MODEL             optional override for the model named in persona.mjs
//   KV_REST_API_URL / KV_REST_API_TOKEN   optional Upstash Redis for the message window
//
// Setup, webhook registration and troubleshooting: docs/TELEGRAM_BOT.md

import { PERSONA, MODEL, FALLBACK_MODELS, HISTORY_MESSAGES, GREETING, RESET_REPLY, FAILURE_REPLY } from '../scripts/lib/telegram/persona.mjs';

const TELEGRAM_API = 'https://api.telegram.org';
const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const HISTORY_TTL_SECONDS = 7 * 24 * 60 * 60;
const DEDUPE_TTL_SECONDS = 10 * 60;
const MAX_INPUT_CHARS = 4000;
const TELEGRAM_MAX_CHARS = 4000;
const REQUEST_TIMEOUT_MS = 30000;
const MODEL_TIMEOUT_MS = 20000;
const NON_TEXT_REPLY = 'I can only read text for now. Send me a message and I will answer.';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Constant-time-ish compare, so a wrong secret cannot be found one character at a time. */
function sameSecret(got, expected) {
  if (!got || !expected || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i += 1) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

/**
 * The rolling per-chat window. Uses the Upstash Redis the Brief already has when
 * KV_REST_API_URL/TOKEN are set, and this instance's memory otherwise, so the bot
 * still answers (with a shorter memory) if the store is missing or down.
 */
function createHistory(env, fetchImpl) {
  const url = (env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN || '';
  const shared = /^https:\/\/[^/\s]+/.test(url) && token.length >= 20;
  const local = new Map();

  const command = async (args) => {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`store refused the request (${res.status})`);
    const body = await res.json();
    if (body.error) throw new Error('store reported an error');
    return body.result;
  };

  return {
    async read(key) {
      try {
        const raw = shared ? await command(['GET', key]) : local.get(key) || null;
        const list = raw ? JSON.parse(raw) : [];
        return Array.isArray(list) ? list : [];
      } catch (error) {
        console.error('telegram: could not read the conversation window', error.message);
        return [];
      }
    },
    async write(key, messages) {
      const value = JSON.stringify(messages);
      try {
        if (shared) await command(['SET', key, value, 'EX', HISTORY_TTL_SECONDS]);
        else local.set(key, value);
      } catch (error) {
        console.error('telegram: could not save the conversation window', error.message);
      }
    },
    async clear(key) {
      try {
        if (shared) await command(['DEL', key]);
        else local.delete(key);
      } catch (error) {
        console.error('telegram: could not clear the conversation window', error.message);
      }
    },
    /** Telegram retries an update it thinks failed; handle each update_id once. */
    async isFirstDelivery(key) {
      try {
        if (!shared) {
          if (local.has(key)) return false;
          local.set(key, '1');
          return true;
        }
        return (await command(['SET', key, '1', 'NX', 'EX', DEDUPE_TTL_SECONDS])) !== null;
      } catch {
        return true;
      }
    }
  };
}

/** Recent messages as Interactions API steps, so the model sees the conversation. */
function conversationSteps(messages) {
  return messages.map((message) => ({
    type: message.role === 'assistant' ? 'model_output' : 'user_input',
    content: [{ type: 'text', text: message.text }]
  }));
}

/** Join the text blocks of the model_output steps; ignore thoughts and other blocks. */
function answerText(interaction) {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  return steps
    .filter((step) => step && step.type === 'model_output')
    .flatMap((step) => (Array.isArray(step.content) ? step.content : []))
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
    .trim();
}

/**
 * One model call. Errors carry `retryable` when another model or another try could work:
 * a busy model answers 429/5xx, a bad request does not.
 */
async function requestAnswer({ env, fetchImpl, messages, model }) {
  let res;
  try {
    res = await fetchImpl(GEMINI_API, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY || '', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input: conversationSteps(messages),
        system_instruction: PERSONA,
        store: false
      }),
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS)
    });
  } catch (cause) {
    // A slow model, a dropped connection or a timeout is worth one more try on another model.
    const error = new Error(`model call failed: ${cause && cause.message}`);
    error.retryable = true;
    throw error;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(`model refused the request (${res.status}): ${JSON.stringify(body).slice(0, 300)}`);
    error.retryable = res.status === 429 || res.status >= 500;
    throw error;
  }
  if (body.status && body.status !== 'completed' && body.status !== 'incomplete') {
    const error = new Error(`model finished with status ${body.status}`);
    error.retryable = body.status === 'failed' || body.status === 'in_progress';
    throw error;
  }
  const text = answerText(body);
  if (!text) throw new Error('model returned no text');
  return text;
}

/**
 * Ask the model, walking through the fallback models when one is busy.
 * A model under heavy demand answers 503 and a different model usually is not,
 * so a person gets an answer instead of an apology.
 */
async function askGemini({ env, fetchImpl, messages }) {
  const candidates = [env.GEMINI_MODEL || MODEL, ...FALLBACK_MODELS].filter(Boolean);
  let lastError;
  for (const model of candidates) {
    try {
      const text = await requestAnswer({ env, fetchImpl, messages, model });
      if (model !== candidates[0]) console.log(`telegram: answered with fallback model ${model}`);
      return text;
    } catch (error) {
      lastError = error;
      if (!error.retryable) throw error;
      console.error(`telegram: ${model} not usable right now (${error.message})`);
    }
  }
  throw lastError;
}

async function sendMessage({ token, chatId, text, fetchImpl }) {
  const res = await fetchImpl(`${TELEGRAM_API}/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, TELEGRAM_MAX_CHARS),
      link_preview_options: { is_disabled: true }
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error('telegram: sendMessage refused', res.status, body.slice(0, 200));
  }
}

async function answerUpdate({ update, token, env, fetchImpl, history }) {
  const message = update && update.message;
  if (!message || !message.chat || typeof message.chat.id === 'undefined') return;

  const chatId = message.chat.id;
  const historyKey = `telegram:window:${chatId}`;
  if (!(await history.isFirstDelivery(`telegram:seen:${update.update_id}`))) return;

  const text = typeof message.text === 'string' ? message.text.trim() : '';
  if (!text) {
    const hasMedia = message.photo || message.voice || message.sticker || message.document || message.audio || message.video;
    if (hasMedia) await sendMessage({ token, chatId, text: NON_TEXT_REPLY, fetchImpl });
    return;
  }

  const command = text.startsWith('/') ? text.split(/[\s@]/)[0].toLowerCase() : '';
  if (command === '/start' || command === '/reset') {
    await history.clear(historyKey);
    await sendMessage({ token, chatId, text: command === '/start' ? GREETING : RESET_REPLY, fetchImpl });
    return;
  }
  if (command === '/help') {
    await sendMessage({ token, chatId, text: 'Send me anything and I will answer. /reset clears what I remember of this chat.', fetchImpl });
    return;
  }

  const messages = [...(await history.read(historyKey)), { role: 'user', text: text.slice(0, MAX_INPUT_CHARS) }];
  let reply;
  try {
    reply = await askGemini({ env, fetchImpl, messages });
  } catch (error) {
    console.error('telegram: no answer from the model', error.message);
    await sendMessage({ token, chatId, text: FAILURE_REPLY, fetchImpl });
    return;
  }

  await history.write(historyKey, [...messages, { role: 'assistant', text: reply }].slice(-HISTORY_MESSAGES));
  await sendMessage({ token, chatId, text: reply, fetchImpl });
}

export function createTelegramHandler({ env = process.env, fetchImpl = fetch } = {}) {
  const history = createHistory(env, fetchImpl);

  return async function handle(request) {
    if (request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
    }
    const token = env.TELEGRAM_BOT_TOKEN || '';
    if (!token || !env.GEMINI_API_KEY) return new Response('Not configured', { status: 503 });

    // Telegram repeats the secret_token from setWebhook in this header on every call.
    // No header, wrong header, or no configured secret means the request is not Telegram.
    if (!sameSecret(request.headers.get('x-telegram-bot-api-secret-token') || '', env.TELEGRAM_WEBHOOK_SECRET || '')) {
      return new Response('Forbidden', { status: 403 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return json({ ok: true });
    }

    try {
      await answerUpdate({ update, token, env, fetchImpl, history });
    } catch (error) {
      console.error('telegram: update failed', error && error.message);
    }

    // Anything but a 2xx makes Telegram resend the same update.
    return json({ ok: true });
  };
}

const handle = createTelegramHandler();

export default { fetch(request) { return handle(request); } };
