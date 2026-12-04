# Going live

Run `npm run doctor` after each step. It checks the real account and says what is missing.

1. **Calls enabled.** Sent support must enable phone calls for the account. Email support@sent.dm. Until then the voice endpoints return an empty list and `npm run setup:number` is refused.
2. **A number.** Use a number that you already hold on Sent, or ask Sent for a new one. The number that takes the calls can also send the text, so callers see the number they dialed.
3. **A host that stays on.** Deploy on Render or with Docker (see the README). The callback has 2.5 seconds to answer, so a host that sleeps when idle, such as the Render free plan, makes the first call fail with `callback_timeout`. Serverless hosts such as Vercel are not supported.
4. **Settings.** Copy `.env.example` to `.env` or set the same variables on the host: `SENT_DM_API_KEY`, `VOICE_NUMBER`, `FORWARD_TO`, `BUSINESS_NAME`, `BUSINESS_TIMEZONE`, `BUSINESS_HOURS`, `ADMIN_PASSWORD` and `PUBLIC_URL`, the HTTPS address of the host.
5. **Templates.** Run `npm run setup:templates`. Sent reviews each template before it can be used, and a text-back is blocked until its template is approved.
6. **The number.** Run `npm run setup:number -- --url https://your-address`. It turns calls on, points the callback at `https://your-address/voice/callback` and saves the callback secret to `.env` as `SENT_VOICE_CALLBACK_SECRET`. The secret is not printed. Sent shows it only once, so copy it from `.env` to the settings of your host too. A callback address change takes effect right away, while binding a voice agent to a number takes about an hour.
7. **The webhook.** Run `npm run setup:webhook -- https://your-address`. It registers `call`, `message` and `contact` events and saves `SENT_DM_WEBHOOK_SECRET`. Restart the app afterwards.
8. **A test question.** Run `npm run doctor -- --test`. Sent sends a synthetic question to the callback and reports whether the app verified it and answered correctly.
9. **A real call.** Call the number from a phone that is not on the list, let it ring out and check that the text arrives. Reply to it and check that the reply appears under Needs reply.
10. **US delivery.** Texts to US phones need 10DLC registration, see [sending-to-real-phones.md](sending-to-real-phones.md).
11. **Hardening.** Set `ADMIN_PASSWORD` to a long password, serve over HTTPS, keep the database on a disk or in Postgres, run one instance and set `TRUST_PROXY=1` behind a proxy.

Rotate the callback secret with `npm run setup:number -- --rotate`. The old secret stops working when Sent answers, so update the host straight after.
