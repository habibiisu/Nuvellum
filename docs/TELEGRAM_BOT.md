# The Nuvellum Telegram assistant

A Telegram bot that answers messages with a language model. The endpoint is
`api/telegram.js` on the same Vercel project as the site, so it costs nothing
extra to run: it is one more serverless function next to `/api/og` and `/api/brief`.

```
Telegram ──webhook POST──> /api/telegram ──> Gemini ──> sendMessage ──> Telegram
                                │
                                └── short rolling window of recent messages per chat
```

Nothing about the site changes: this adds a function, not a page.

## Changing the bot's voice

Everything the bot is told lives in **`scripts/lib/telegram/persona.mjs`**:

| What | Where |
| --- | --- |
| Who the bot is, tone, language rules | `PERSONA` |
| Which model answers | `MODEL` |
| How much of the conversation it remembers | `HISTORY_MESSAGES` |
| The /start, /reset and error lines | `GREETING`, `RESET_REPLY`, `FAILURE_REPLY` |

Edit that file, commit to `main`, and the next Vercel deploy picks it up. There is
nothing else to change to make it warmer, shorter, more formal, or to give it a name.

## Behaviour

- Answers any text message. Replies in the language the person writes in.
- `/start` greets and clears the chat's memory. `/reset` clears it. `/help` explains itself.
- Keeps the last `HISTORY_MESSAGES` messages per chat, so it can follow a conversation.
  Stored in the Brief's Upstash Redis under `telegram:window:<chat id>`, expiring after 7 days;
  if Redis is not configured it falls back to the function instance's memory.
- Non-text updates (photos, stickers, voice, documents, edits, channel posts) never error:
  media gets one short line, everything else is ignored.
- Telegram retries an update it thinks failed. Each `update_id` is handled once.
- A model failure answers with `FAILURE_REPLY` instead of silence.

## Security

- Every request must carry the `X-Telegram-Bot-Api-Secret-Token` header that Telegram copies
  from the `secret_token` given to `setWebhook`. Requests without it get `403`.
- The endpoint answers `503` until `TELEGRAM_BOT_TOKEN` and `GEMINI_API_KEY` are both set.
- Gemini calls use `store: false`, so Google does not keep the interaction.
- No secret is ever in the repository. The repo is public.

## Environment variables (Vercel → Project → Settings → Environment Variables)

| Variable | Required | What |
| --- | --- | --- |
| `TELEGRAM_BOT_TOKEN` | yes | BotFather token |
| `TELEGRAM_WEBHOOK_SECRET` | yes | random string; the same value is passed to `setWebhook` |
| `GEMINI_API_KEY` | yes | Google AI Studio key |
| `GEMINI_MODEL` | no | overrides `MODEL` from the persona file |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | no | already set for the Brief; enables the shared message window |

Set them for Production (and Preview if you want to test on a preview deployment),
then **redeploy**: environment changes only reach a new deployment.

## Registering the webhook

Once the deployment is live:

```bash
curl -sS "https://api.telegram.org/bot$TELEGRAM_BOT_TOKEN/setWebhook" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://www.nuvellum.news/api/telegram","secret_token":"'"$TELEGRAM_WEBHOOK_SECRET"'","allowed_updates":["message"],"drop_pending_updates":true}'
```

Check it with `getWebhookInfo`: it should show the URL, `pending_update_count: 0`,
and no `last_error_message`. To stop the bot answering, call `deleteWebhook`.

## Local check without deploying

`node --test tests/telegram.test.mjs` exercises the handler with a stubbed fetch:
the secret check, /start, /reset, a normal answer, the rolling window, and a model failure.
