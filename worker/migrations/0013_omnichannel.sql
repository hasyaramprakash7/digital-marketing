-- All-in-one marketing: Instagram + Facebook + Ads + Content scheduler + CRM on top of the WhatsApp agent.
-- Every table is new (additive): existing WhatsApp data is untouched.

-- One Meta connection per business (Facebook Login for Business / Embedded Signup or a pasted token).
CREATE TABLE IF NOT EXISTS meta_connections (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  user_token_enc TEXT,                   -- long-lived user / system-user token (AES-GCM)
  token_expires_at TEXT,
  page_id TEXT, page_name TEXT, page_token_enc TEXT,
  ig_user_id TEXT, ig_username TEXT,
  ad_account_id TEXT, ad_account_name TEXT, ad_currency TEXT,
  dataset_id TEXT,                       -- Conversions API dataset (pixel) for CAPI events
  ad_account_status INTEGER,             -- 1 active, 2 disabled, 3 unsettled, 9 grace period, 101 closed…
  wa_billing_error TEXT,                 -- last WhatsApp payment error (131042) — cleared when messages deliver again
  billing_checked_at TEXT,
  webhooks_ok INTEGER NOT NULL DEFAULT 0,
  settings TEXT NOT NULL DEFAULT '{}',   -- messengerAi, igAi, storyReplies, mentions, icebreakers, reminders…
  connected_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS meta_conn_page ON meta_connections (page_id);
CREATE INDEX IF NOT EXISTS meta_conn_ig ON meta_connections (ig_user_id);

-- Unified contact (one person across WhatsApp, Instagram, Facebook) = the CRM card.
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  wa_phone TEXT,                          -- links to leads.phone
  ig_id TEXT,                             -- Instagram-scoped id
  fb_id TEXT,                             -- Page-scoped id (Messenger)
  email TEXT,
  stage TEXT NOT NULL DEFAULT 'new',      -- new | qualified | booked | won | lost
  source TEXT,                            -- "IG Reel: 2BHK Tour", "FB Lead Ad: Summer Batch", "Click-to-WhatsApp: …"
  source_channel TEXT,                    -- instagram | facebook | whatsapp | leadgen | ctwa
  ctwa_clid TEXT, leadgen_id TEXT, ad_id TEXT, campaign_ref TEXT,
  answers TEXT NOT NULL DEFAULT '{}',
  assigned_to TEXT,
  value REAL,
  notes TEXT,
  capi_sent TEXT NOT NULL DEFAULT '{}',   -- events already sent to Meta, e.g. {"QualifiedLead":"2026-…"}
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_wa ON contacts (tenant_id, wa_phone) WHERE wa_phone IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS contacts_ig ON contacts (tenant_id, ig_id) WHERE ig_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS contacts_fb ON contacts (tenant_id, fb_id) WHERE fb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_stage ON contacts (tenant_id, stage, updated_at DESC);

-- Instagram / Messenger conversations (WhatsApp keeps using leads + messages).
CREATE TABLE IF NOT EXISTS social_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,                  -- instagram | facebook
  user_id TEXT NOT NULL,                  -- IGSID / PSID
  contact_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  last_message_at TEXT, last_preview TEXT, last_inbound_at TEXT,
  unread INTEGER NOT NULL DEFAULT 0,
  ai_paused INTEGER NOT NULL DEFAULT 0,
  hot INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, channel, user_id)
);
CREATE INDEX IF NOT EXISTS social_threads_recent ON social_threads (tenant_id, last_message_at DESC);

CREATE TABLE IF NOT EXISTS social_messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  thread_id TEXT NOT NULL REFERENCES social_threads(id) ON DELETE CASCADE,
  direction TEXT NOT NULL,                -- in | out
  sent_by TEXT NOT NULL,                  -- customer | ai | agent | automation
  text TEXT NOT NULL DEFAULT '',
  meta TEXT,
  mid TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS social_messages_thread ON social_messages (thread_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS social_messages_mid ON social_messages (tenant_id, mid) WHERE mid IS NOT NULL;

-- Never-lost inbox for Instagram / Facebook webhooks: stored first, processed right after (retried by the cron).
CREATE TABLE IF NOT EXISTS social_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  kind TEXT NOT NULL,                     -- ig_message | fb_message | ig_comment | fb_comment | leadgen | ig_mention | story_reply
  dedupe TEXT,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending | done | failed | skipped
  tries INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS social_events_dedupe ON social_events (dedupe) WHERE dedupe IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_events_pending ON social_events (status, created_at);

-- Comment-to-DM keyword rules (Instagram Reels/posts and Facebook Page posts).
CREATE TABLE IF NOT EXISTS comment_rules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,                  -- instagram | facebook
  media_id TEXT,                          -- NULL = any post; or a scheduled post id "post:<id>" until it is published
  media_caption TEXT, media_thumb TEXT,
  keywords TEXT NOT NULL DEFAULT '[]',    -- ["PRICE","LOCATION"]; empty = any comment
  public_reply TEXT NOT NULL DEFAULT '',
  dm_text TEXT NOT NULL,
  follow_gate INTEGER NOT NULL DEFAULT 0,
  follow_gate_text TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  hits INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_rules_tenant ON comment_rules (tenant_id, channel, active);

-- Facebook / Instagram instant-form router.
CREATE TABLE IF NOT EXISTS leadform_routes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL,
  form_name TEXT NOT NULL DEFAULT '',
  template_name TEXT, template_language TEXT NOT NULL DEFAULT 'en', template_params TEXT NOT NULL DEFAULT '[]',
  assign_to TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  leads INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, form_id)
);

-- Content scheduler (Instagram + Facebook).
CREATE TABLE IF NOT EXISTS scheduled_posts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                     -- image | reel | carousel | text
  media TEXT NOT NULL DEFAULT '[]',       -- public URLs (R2)
  caption TEXT NOT NULL DEFAULT '',
  to_instagram INTEGER NOT NULL DEFAULT 1,
  to_facebook INTEGER NOT NULL DEFAULT 1,
  publish_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled', -- draft | scheduled | publishing | published | partial | failed
  ig_media_id TEXT, ig_container_id TEXT, fb_post_id TEXT,
  error TEXT,
  rule TEXT,                              -- optional comment-to-DM rule to attach when it goes live (JSON)
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS scheduled_posts_due ON scheduled_posts (status, publish_at);
CREATE INDEX IF NOT EXISTS scheduled_posts_tenant ON scheduled_posts (tenant_id, publish_at DESC);

-- Ads launched from the Ads Hub.
CREATE TABLE IF NOT EXISTS ad_launches (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  goal TEXT NOT NULL,                     -- whatsapp | instagram_dm | lead_form
  daily_budget INTEGER NOT NULL,          -- in the ad account's currency (whole units, e.g. ₹500)
  targeting TEXT NOT NULL DEFAULT '{}',
  creative TEXT NOT NULL DEFAULT '{}',
  campaign_id TEXT, adset_id TEXT, creative_id TEXT, ad_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft',   -- draft | active | paused | failed
  error TEXT,
  insights TEXT NOT NULL DEFAULT '{}',    -- spend, impressions, clicks, leads (refreshed)
  insights_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ad_launches_tenant ON ad_launches (tenant_id, created_at DESC);

-- Shared AI brain: brochure text, price list, FAQs used by WhatsApp, Instagram and Facebook.
CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text',      -- text | pdf | faq | price
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS knowledge_tenant ON knowledge (tenant_id);

-- Day 1 / Day 3 / Day 7 WhatsApp follow-ups.
CREATE TABLE IF NOT EXISTS drips (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  segment TEXT NOT NULL DEFAULT 'not_booked', -- not_booked | all | not_replied
  steps TEXT NOT NULL DEFAULT '[]',       -- [{day:1, template:"x", language:"en"}]
  active INTEGER NOT NULL DEFAULT 1,
  sent INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS drip_sends (
  drip_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  step INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (drip_id, phone, step)
);

-- Booking reminders already sent (one per lead per booking time).
CREATE TABLE IF NOT EXISTS booking_reminders (
  tenant_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  booked_at TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, phone, booked_at)
);

-- Self sign-up from the website: an admin approves it, then the business connects Meta in the setup wizard.
CREATE TABLE IF NOT EXISTS signups (
  id TEXT PRIMARY KEY,
  business_name TEXT NOT NULL,
  industry TEXT, city TEXT, languages TEXT,
  email TEXT, phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting', -- waiting | approved | rejected
  tenant_id TEXT,
  created_at TEXT NOT NULL, decided_at TEXT
);
CREATE INDEX IF NOT EXISTS signups_status ON signups (status, created_at);
