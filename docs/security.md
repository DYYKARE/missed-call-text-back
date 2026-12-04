# Security design

## Callbacks and webhooks

- The question that Sent sends to `/voice/callback` is signed with the callback secret of the number, and webhooks are signed with the webhook secret. Both use the scheme of Sent webhooks: an HMAC SHA-256 over `id.timestamp.body`, with the key taken from the base64 part of the secret after `whsec_`.
- The signature is checked in constant time over the raw bytes of the body, before the body is parsed. The two secrets are separate, so a webhook cannot pass as a call question.
- Requests whose timestamp is more than five minutes from the clock are refused, which stops a captured request from being replayed later.
- A bad signature gets 401. Sent treats a 4xx answer as a refusal of the call and does not retry it.
- When a secret is not configured the route answers 503 and does nothing, so an unsigned request is never trusted.
- The callback body is limited to 32 KB and the webhook body to 100 KB, and an oversized body is refused while it is read.
- Webhook event ids are stored and a repeated id is processed once. A failure while processing releases the id and answers 500, so Sent delivers the event again.
- Sent signs with one of two header sets, and the app uses one set and never mixes them. With the v2 set, `webhook-id` is signed and is also the event id. With the v1 set, `x-webhook-id` is the constant subscription id that is signed, and `x-webhook-event-id` is the unique id used to deduplicate. A v1 webhook without `x-webhook-event-id` is refused with 401.

## Callers are untrusted

- A caller can only cause one text per window to their own number, and the daily cap limits the cost of an attack with many numbers.
- The number to text comes from the call that Sent reported. No request field chooses a recipient.
- Reply text is stored and shown as plain text. The pages never insert it as HTML.

## Privacy

- Numbers are masked in every list and in every alert, for example `+1 *** *** 0100`. The full number appears only in a detail view behind the admin login.
- The database holds caller numbers, reply text and call times. The app does not delete them automatically, so remove old rows on the schedule that your privacy policy states.
- Opt-outs are stored in the database and honored even when Sent would also block the text.
- Logs contain call ids and Sent error messages, not caller numbers.

## Admin access

When `ADMIN_PASSWORD` is set, every admin API sits behind a signed `HttpOnly`, `SameSite=Lax` cookie that is valid for 12 hours and `Secure` on HTTPS. Five wrong passwords in five minutes from one address are refused, and the address comes from `TRUST_PROXY` rather than from a header that a client can set. Without a password the page is open and the app warns at startup.

## The cron route

`GET /api/cron/tick` runs the periodic checks, so it is not public. It accepts only `Authorization: Bearer <CRON_SECRET>`. The app hashes both values and compares the digests in constant time, answers `401` with the same body for a missing, wrong or unconfigured secret, and runs nothing in those cases. The secret is never in the address, never logged and never shown on the readiness card. On Vercel the app refuses to start without it, and a value shorter than 16 characters or with a space is refused, because Vercel sends it in an HTTP header.

## Secrets

Keys and secrets come from environment variables. The setup commands write `.env` with mode 0600. `npm run setup:number` saves the callback secret to `.env` and does not print it, because Sent shows it only once. `.env` is in `.gitignore`. Rotate a leaked key in the Sent dashboard first and then update the environment.

## Other measures

Security headers on every response (`nosniff`, frame denial, referrer policy and permissions policy), no `X-Powered-By` header, a limit on the size of every body, redirects are not followed by the alert sender and its requests time out after 5 seconds, and the SDK calls time out after 15 seconds.
