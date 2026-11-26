# Bluxury Growth Suite — WhatsApp + Instagram + Facebook + Ads on Cloudflare

One Cloudflare Worker (`worker/`) serves the dashboard, the API, the Meta webhooks and the cron jobs.
Stack: Workers · D1 (SQLite) · Durable Objects · R2 · Workers AI (Llama 3.3 70B + Whisper) · Cron Triggers.

## Screens (dashboard sidebar)

| Screen | What it does | Code |
|---|---|---|
| Omni-Inbox (`#/home`) | WhatsApp + Instagram DM + Messenger in one list. Filters All / WhatsApp / Instagram / Facebook / Unread / Hot. AI on/off per chat, human reply, lead card with source and 1-click stage buttons | `public/omni.js` `renderOmniInbox` |
| WhatsApp | Links to flow builder / AI / broadcasts, **template manager** (live Approved / Pending / Rejected, submit new), **drip follow-ups** (Day 1/3/7), connection health + billing | `renderWhatsApp` |
| Instagram | **Comment-to-DM** per Reel/post (keywords, public reply, private DM, follow-gate), story-reply + mention auto-DMs, 4 DM icebreakers, AI toggle | `renderInstagram` |
| Facebook | **Instant-form router** (form → WhatsApp template + salesperson), Page comment-to-Messenger, Messenger AI + icebreakers | `renderFacebook` |
| Content scheduler | Upload to R2, AI caption, cross-post IG + FB, month calendar, publish now / schedule, pre-attached comment-to-DM rule | `renderContent` |
| Ads Hub | Account status + balance bar, 3-step launcher (Click-to-WhatsApp / Click-to-IG-DM / Lead form; city + km radius, ages, daily budget), live ROI table (spend → leads → qualified → closed, CPL), pause + budget edit | `renderAds` |
| CRM & Bookings | Kanban New → AI Qualified → Visit Booked → Won → Lost (drag & drop), 14-day bookings view, WhatsApp reminders N hours before | `renderCrm` |
| Get started | 4-step wizard: profile → Meta connect (Facebook Login for Business / Embedded Signup popup, or pasted system-user token) → AI brain → Meta Billing Hub | `renderSetup` |
| AI brain | Shared knowledge (brochure PDF → text with Workers AI, FAQs, price list) used on every channel | `renderBrain` |
| Sign-ups (admin) | Website registrations ("Create an account" on the sign-in page) → approve → business + sign-in key | `renderSignups` |

## Automated flows

| Trigger | Capture | Qualify | Close |
|---|---|---|---|
| IG Reel / FB post comment | `POST /webhook` (object `instagram` / `page`) → stored in `social_events` → public reply + private DM (follow-gate via quick reply + `is_user_follow_business`) | AI chats in the DM, asks for WhatsApp number; a typed number creates the WhatsApp lead and links the contact | Stage buttons in CRM → Conversions API |
| FB / IG instant form | `leadgen` webhook → fetch lead (`/{leadgen_id}`) → WhatsApp template from the form route, assigned salesperson, push alert | Customer replies on WhatsApp → existing flow + Llama 3.3 + Whisper voice notes | Won → `Purchase` CAPI event with `lead_id` |
| Click-to-WhatsApp ad | WhatsApp message with `referral` → contact source "Click-to-WhatsApp: <ad>" + `ctwa_clid` | Durable Object booking flow (unchanged) | Qualified / Won → CAPI `business_messaging` event with `ctwa_clid` |

Never-lost: every Instagram/Facebook event is written to D1 before Meta gets `200`, processed right away, and retried by the 10-minute cron (5 tries).

## Billing (clients pay Meta directly)
* WhatsApp error **131042** on a status webhook → `meta_connections.wa_billing_error` → red banner on every page with **Top up Meta balance**. Cleared automatically on the next delivered message.
* Ad account checked every 3 h (`account_status`): 2 disabled, 3 unsettled, 8 pending settlement, 9 grace period … → banner + phone push. Cleared when Meta reports Active again.

## Data (migration `0013_omnichannel.sql`, additive)
`meta_connections`, `contacts` (unified contact = CRM card), `social_threads`, `social_messages`, `social_events`, `comment_rules`, `leadform_routes`, `scheduled_posts`, `ad_launches`, `knowledge`, `drips`, `drip_sends`, `booking_reminders`, `signups`.

## API
All under `/api/omni/:tenantId/…` (same Bearer auth as the rest): `summary`, `meta/config|connect|select|dataset`, `settings`, `icebreakers`, `threads[/:id/messages]`, `contacts[/:id]`, `contacts/wa/:phone`, `bookings`, `ig/media`, `fb/posts`, `rules`, `leadforms[/:formId]`, `media`, `ai/write`, `posts[/:id/publish]`, `ads[/account|/:id/status|/:id/budget]`, `knowledge[/pdf]`, `wa/templates`, `wa/health`, `drips`. Public: `POST /auth/signup`. Admin: `/api/signups`.

## Meta app setup (one time, by the admin)
1. developers.facebook.com → your app → add products **WhatsApp**, **Messenger** (+ Instagram), **Webhooks**, **Marketing API**, **Facebook Login for Business**.
2. Webhooks: callback `https://<worker>/webhook`, verify token = `WHATSAPP_VERIFY_TOKEN`. Subscribe objects **Page** (`messages`, `messaging_postbacks`, `feed`, `leadgen`, `mention`), **Instagram** (`messages`, `comments`, `mentions`) and **WhatsApp Business Account** (`messages`).
3. Facebook Login for Business → create a configuration (Embedded Signup for WhatsApp + permissions `pages_show_list, pages_manage_metadata, pages_messaging, pages_read_engagement, pages_manage_posts, leads_retrieval, instagram_basic, instagram_manage_messages, instagram_manage_comments, instagram_content_publish, ads_management, ads_read, business_management, whatsapp_business_management, whatsapp_business_messaging`).
4. Set on the Worker: `META_APP_ID` and `META_CONFIG_ID` (vars in `wrangler.jsonc`), `META_APP_SECRET` (secret, already set).
5. App Review for those permissions before other businesses can use them (until then it works for app admins/testers).

Without `META_CONFIG_ID` the "Connect" button explains this; a business (or admin) can still paste a system-user token in Setup.

## Deploy
`cd worker && npm run deploy` → deploys to **https://digital-marketing.hasya7893828468.workers.dev** (own D1 `digital-marketing`, R2 `digital-marketing-media` / `digital-marketing-private`). The original WhatsApp-only app `whatsapp-agent` is not deployed from this repo.
