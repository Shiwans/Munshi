# Taking Munshi to WhatsApp

Telegram is free and already works, so it's where we prove traders want Munshi. WhatsApp is where the traders already are.
This page covers the steps, what Meta charges, and what changes in the code. (Prices checked October 2026; Meta revises them
every few months, so check the official page before going live.)

## What it costs

| Message | Who starts it | Price in India (per message) |
|---|---|---|
| **Service**: Munshi replies within 24 h of the trader's last message | the trader | **First 1,000 a month free** per business number, then about ₹0.115 |
| **Utility template**: a message Munshi starts, e.g. the evening hisaab | Munshi | about ₹0.115 |
| **Marketing template**: offers, announcements | Munshi | about ₹0.86 |
| **Authentication**: OTP codes | Munshi | about ₹0.115 |

- Add **18% GST** to every charge.
- If the trader arrived from a Click-to-WhatsApp ad, **every** message is free while that window is open (up to 7 days).
- Utility templates sent as a reply inside the 24-hour window used to be free; since 1 October 2026 they are charged too.
- Meta's free service allowance was unlimited until 30 September 2026. Since **1 October 2026** it is 1,000 a month per
  number, and unused messages don't roll over.
- A **payment method** (card) must be on the WhatsApp Business account, or Meta stops delivering once the free 1,000 are used.
- Billing is monthly, in arrears, as long as the number is in use. There is no plan that stays free beyond the 1,000.

**What that means for Munshi:** a trader using it daily sends about 25 messages a day, roughly 750 Munshi replies a month. The
free 1,000 covers about **one active trader**. After that each trader costs roughly **₹90–100 a month** (replies + GST), plus
₹4–5 a month if they get the evening summary. Telegram costs ₹0. So charge traders before moving everyone to WhatsApp,
or keep Telegram as the free tier and make WhatsApp the paid tier.

## Steps (about 1–2 weeks, mostly waiting for Meta)

1. **Meta Business account**: business.facebook.com → create one with your real name and business name.
2. **Verify the business**: Business Settings → Security Center → Start verification. Upload a GST certificate, Udyam
   registration or shop licence, and the business phone or website must match. Takes 2–10 working days.
3. **A phone number for Munshi**: a new SIM (any operator) that is **not** on WhatsApp or WhatsApp Business. It becomes
   Munshi's number. You can't use it in the WhatsApp app any more.
4. **WhatsApp Cloud API**: developers.facebook.com → My Apps → Create app → Business → add **WhatsApp**. Add the number,
   verify it by SMS, set the display name "Munshi" (Meta approves it in 1–2 days). Use Meta's own Cloud API directly: no
   reseller fee. Resellers (AiSensy, Interakt, Wati…) add ₹1,000–3,000 a month for a dashboard Munshi doesn't need.
5. **Permanent token**: Business Settings → System users → add an admin system user → generate a token with
   `whatsapp_business_messaging` and `whatsapp_business_management`. It goes in `.env` as `WHATSAPP_TOKEN`.
6. **Payment method**: WhatsApp Manager → Payment settings → add a card.
7. **Webhook**: WhatsApp needs a public `https://` address that it calls for each message. On the server: a domain (or a
   free `*.duckdns.org` name) + Caddy for HTTPS. Point Meta's webhook at `https://<domain>/whatsapp` with a verify token.
8. **Templates** (only for messages Munshi starts, like the evening hisaab): submit them as **Utility** in WhatsApp Manager
   in Hindi and English; approval takes minutes to a day.
9. **AI policy**: since January 2026 Meta allows AI only for a specific business task on WhatsApp, not as a general
   chatbot. Munshi qualifies: it only keeps the khata and refuses everything else (code gate + Laya). Keep it that way.

## What changes in the code (about 1–2 days)

The brain (`src/bot/handler.js`) is already channel-agnostic. A new adapter, `src/bot/whatsapp.js`, next to `telegram.js`:

- receives the webhook, checks Meta's signature, downloads photos and voice notes from the Media API;
- sends text replies; turns the ✅/❌ card buttons into WhatsApp **reply buttons** (max 3, 20 characters each);
- sends the HTML report and CSV with `/export` as documents;
- turns the evening summary into an approved utility template;
- uses the WhatsApp number as the trader id. Telegram and WhatsApp khatas stay separate unless we add a "link" step.

Invites, caps, encryption, backups and admin alerts work unchanged: they don't depend on the channel.

## Sources

- [WhatsApp Business Platform pricing (Meta)](https://developers.facebook.com/docs/whatsapp/pricing)
- [WhatsApp API pricing in India 2026 (MyOperator)](https://myoperator.com/blog/whatsapp-business-api-pricing-india-2026)
- [India 2026: your chatbot's replies cost money again (DEV)](https://dev.to/manpreet171/whatsapp-business-api-pricing-in-india-2026-your-chatbots-replies-cost-money-again-1iai)
