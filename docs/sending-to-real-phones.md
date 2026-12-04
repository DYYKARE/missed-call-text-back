# Why a text may not send, and the compliance you need to apply for

A missed call is always recorded and the callback always answers. A text only reaches a phone when your Sent account is allowed to send to that country, and many countries make you register before they allow business texts. This is the usual reason a text shows "failed" or "blocked" on the admin page while the app itself is fine. This page explains each cause, which registration fixes it and how to apply.

## The short version

| What you see | Why it happens | What to apply for |
| --- | --- | --- |
| Only your own number receives texts, others are `blocked` with `BUSINESS_035` | The Sent account is not onboarded yet. | Finish identity and business verification (KYC) in the Sent dashboard. |
| A text to a country fails with `DELIVERY_003` | The account has no sender set up for that country. | Add a sender for the country. Some countries need a registration or documents first. |
| Texts to US phones fail with `DELIVERY_003` | US carriers only accept business texts from registered numbers. | Register for 10DLC, the US business texting registration. |
| Callers get the text but their reply goes nowhere | The text came from a sender name, which cannot receive replies. | Add a real number in that country, or connect WhatsApp. |
| The text is `blocked` with `BUSINESS_005` | The template `missed_call_text_back` is not approved yet. | Wait for Sent to approve it, or check its status with `npm run doctor`. |
| Texts stop with a balance error | The account is out of credit. | Add credit in Billing. |

## Compliance checklist

Work down this list once, in this order.

1. **Onboarding (KYC).** In the Sent dashboard, complete the verification flow and add a payment method. Until then Sent only lets the account text its verified number.
2. **Phone calls.** Sent support must enable phone calls for the account. Email support@sent.dm. The voice endpoints answer with an empty list until then, and `npm run setup:number` is refused.
3. **A sender for each country you text.** In **Channels**, add the country. Sender names (alphanumeric senders) are the simplest, they need 3 to 11 letters and they send only.
4. **US registration (10DLC).** Needed before any text reaches a US phone. See the United States section.
5. **A way to receive replies.** A real number in the caller's country, or WhatsApp. The same number can take the calls and send the text, so callers see the number they dialed.
6. **Templates.** Run `npm run setup:templates`. Both templates need approval, and Sent blocks a text-back until its template is approved.
7. **A webhook.** Run `npm run setup:webhook -- https://your-address` so that call results, delivery updates and replies reach the app.

## Error codes

When a text fails, the admin page shows Sent's code and a hint under the call.

| Code | What Sent says | Cause | Fix |
| --- | --- | --- | --- |
| `BUSINESS_035` | Until the account is onboarded, messages can only be sent to its verified phone number. | The account has not finished onboarding. | Finish KYC, wait for `ONBOARDED`, or ask Sent support. Test with the verified number meanwhile. |
| `DELIVERY_003` | The account has no sender set up for this destination on this channel. | No sender covers the country, or the country needs a registered sender. | Add the market for the country in **Channels** or with `POST /v3/channels/sms`. For the United States, complete 10DLC. |
| `BUSINESS_029` | A number the text was pinned to is not an active sender. | The chosen number is not active on the account. | Wait until the number shows `ACTIVE` under **Channels**. |
| `BUSINESS_005` | The template is not approved. | Sent has not approved `missed_call_text_back` yet. | Wait for the approval. The text is not retried, so the next missed call from the caller tries again. |
| `BUSINESS_004` | The recipient opted out. | The caller texted STOP. | Nothing. The app also stores the opt-out and skips the caller. |

For any other code, search the [Sent error catalog](https://docs.sent.dm/reference/api/error-catalog).

## Adding a country

A sender is added per country, in the dashboard under **Channels** or with the Sent API. Sender names send only. A real number can also receive replies.

| Country group | What to expect |
| --- | --- |
| Many countries in Europe, the Middle East, Africa and Latin America, plus Japan, South Korea and Hong Kong | A sender name can be added through the API without documents. These send only. |
| Countries such as the United Kingdom, Australia, Singapore, France and Italy | Documents must be uploaded in the Sent dashboard. The API refuses them. |
| United States | A plain local number is not enough. Register for 10DLC. |

A number from one country cannot send to another country. A US number sending to a phone elsewhere fails with `DELIVERY_003`, so each country you serve needs its own sender.

## United States: why it is rejected, and how to fix it

A text to a US phone fails with `DELIVERY_003` until your account has a registered US sender. US carriers only accept business texts from numbers registered with The Campaign Registry. This is called 10DLC.

### Register in the Sent dashboard

1. Open **Compliance** in the sidebar and select **Apply** on the US 10DLC notice, or go straight to https://app.sent.dm/dashboard/brand-registration.
2. Fill in the form. The table below says what to enter.
3. Sent's compliance team reviews it and gives feedback, then submits it to the registry. Support at support@sent.dm answers questions about the status.
4. When it is approved, open **Channels**, then the SMS tab, and check that the United States shows `ACTIVE`. New texts to US phones then deliver, and nothing in the app changes.

### What to enter

| Field | What to enter for this app |
| --- | --- |
| Brand name | The name callers know, for example `Maple Street Dental`. |
| Business details | Legal business name, business type, tax ID (EIN), address, website, and a contact name, email and phone. These come from your KYC form. |
| Campaign description | Say what the app really does: it sends one text to a person who called the business number and was not answered, and it answers their replies. |
| Opt-in method | Describe the real flow. The person phoned the business, and the text responds to that call. Sent's compliance team tells you whether that description is enough for your use case. |
| Sample message | The template text, for example `Hi, this is Maple Street Dental. Sorry we missed your call. Reply to this text with what you need and we will get back to you. Reply STOP to opt out.` |

### Autoresponses

Every campaign needs documented autoresponses for opt-out and help. Sent answers `STOP`, `START` and `HELP` itself. The app does not reply to those keywords, and it flags them under "Left to Sent" on the admin page.

### If it is rejected

Sent's compliance team tells you what to correct and how to resubmit. Do not change the texts that the app sends to match a registration until the template is approved again, because Sent approves the exact template text.

## Replies stay on one number

A caller must answer the number the text came from. The app asks Sent to send the text from the number that took the call when that number is an active SMS number of the account. When the caller replies, Sent posts a `message.received` event and the reply appears under Needs reply. If your account has no number that can receive replies, the caller still gets the text, and the readiness card on the admin page says that replies cannot arrive.

If Sent leaves a number in `PROVISIONING` for a long time, email support@sent.dm with the market's status code and ask what it is waiting for.

## Test in this order

1. Run with `SENT_SANDBOX=true` and `npm run simulate -- missed`. Sent validates every request and sends nothing, so you can try numbers from any country.
2. Switch sandbox off, call the number from your own phone and let it ring out. Check that the text arrives and the admin page shows `delivered`.
3. Reply to the text from the same phone. Check that the reply appears under Needs reply.
4. Call from a phone in a country where you added a sender. Check the admin page for a code if the text fails.

## Look at the account from the command line

Run `npm run doctor`. It checks the key, the voice number, the callback address, the webhook, the template and the reply channel against the real account and says in plain words what is missing.
