// Content scheduler (Instagram + Facebook), Ads Hub (Marketing API), Conversions API, billing watch,
// WhatsApp drip follow-ups and booking reminders. Runs from the dashboard API and the 10-minute cron.
import { newId, sha256Hex } from './crypto.js';
import { json, nowIso } from './text.js';
import { getTenant, rowToTenant, tenantAccessToken } from './db.js';
import { outboundRecorder, publish } from './chatlog.js';
import { WhatsAppClient } from './whatsapp.js';
import { metaCall, getConnection, rowToConnection, saveConnection, pageToken, userToken, AD_STATUS, AD_STATUS_BAD } from './meta.js';
import { businessFacts } from './ai.js';
import { knowledgeText, getContact } from './social.js';
import { geocode } from './geo.js';

const clip = (s, n) => String(s ?? '').slice(0, n);

// ================= AI writer (captions, ad copy) =================
export async function aiWrite(env, tenant, kind, brief) {
  if (!env.AI) throw new Error('Workers AI is not available.');
  const kb = await knowledgeText(env, tenant._id, 2500);
  const asks = {
    caption: 'Write one Instagram/Facebook caption: a strong first line hook, 2-4 short lines, a clear call to action (comment a keyword or DM us), and 5-8 relevant hashtags at the end. Use a few emojis.',
    ad: 'Write ad copy as JSON {"headline": "<= 40 chars", "primary": "<= 200 chars, benefit-led, ends with a call to action", "description": "<= 30 chars"}. Only the JSON.',
    template: 'Write a short WhatsApp marketing message (<= 400 chars) that can be submitted as a template; use {{1}} for the customer name. Only the message.',
  };
  const r = await env.AI.run(env.AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    messages: [
      { role: 'system', content: `You are a social media marketer for this business. Match the language the brief is written in (English, Telugu, Hindi…).\n${asks[kind] || asks.caption}\n\nBUSINESS:\n${businessFacts(tenant)}${kb ? `\n\nKNOWLEDGE:\n${kb}` : ''}` },
      { role: 'user', content: clip(brief || 'Our latest offer', 1000) },
    ], max_tokens: 400, temperature: 0.7,
  });
  const text = String(r?.response || '').trim();
  if (kind === 'ad') { try { return JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] || '{}'); } catch { return { headline: '', primary: text, description: '' }; } }
  return text;
}

// ================= Content scheduler =================
export function rowToPost(r) {
  if (!r) return null;
  return { _id: r.id, kind: r.kind, media: json(r.media, []), caption: r.caption, toInstagram: !!r.to_instagram, toFacebook: !!r.to_facebook, publishAt: r.publish_at,
    status: r.status, igMediaId: r.ig_media_id, fbPostId: r.fb_post_id, error: r.error, rule: json(r.rule, null), createdAt: r.created_at };
}

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function igContainerReady(env, tok, id, waitMs = 0) {
  const until = Date.now() + waitMs;
  for (;;) {
    const s = await metaCall(env, tok, 'GET', id, { fields: 'status_code,status' });
    if (!s.status_code || s.status_code === 'FINISHED') return 'ready';
    if (s.status_code === 'ERROR' || s.status_code === 'EXPIRED') throw new Error(`Instagram could not process the media (${s.status || s.status_code}).`);
    if (Date.now() > until) return 'wait';
    await sleep(3000);
  }
}

/** Publishes one post; a Reel still being processed by Instagram is finished on a later cron tick. */
export async function publishPost(env, row) {
  const post = rowToPost(row);
  const conn = await getConnection(env, row.tenant_id);
  if (!conn?.pageId) throw new Error('Connect a Facebook Page / Instagram account first.');
  const tok = await pageToken(env, conn);
  const errors = []; const set = {};
  const media = post.media;
  // ---- Instagram ----
  if (post.toInstagram && !post.igMediaId) {
    try {
      if (!conn.igUserId) throw new Error('No Instagram business account is linked to this Page.');
      if (!media.length) throw new Error('Instagram needs a photo or video.');
      let container = row.ig_container_id;
      if (!container) {
        if (post.kind === 'reel') container = (await metaCall(env, tok, 'POST', `${conn.igUserId}/media`, { media_type: 'REELS', video_url: media[0], caption: post.caption, share_to_feed: true })).id;
        else if (post.kind === 'carousel' && media.length > 1) {
          const children = [];
          for (const url of media.slice(0, 10)) children.push((await metaCall(env, tok, 'POST', `${conn.igUserId}/media`, /\.(mp4|mov)$/i.test(url) ? { media_type: 'VIDEO', video_url: url, is_carousel_item: true } : { image_url: url, is_carousel_item: true })).id);
          for (const ch of children) await igContainerReady(env, tok, ch, 20000);
          container = (await metaCall(env, tok, 'POST', `${conn.igUserId}/media`, { media_type: 'CAROUSEL', children: children.join(','), caption: post.caption })).id;
        } else container = (await metaCall(env, tok, 'POST', `${conn.igUserId}/media`, { image_url: media[0], caption: post.caption })).id;
        set.ig_container_id = container;
      }
      if ((await igContainerReady(env, tok, container, post.kind === 'reel' ? 15000 : 20000)) === 'wait') {
        set.status = 'publishing';
      } else {
        set.ig_media_id = (await metaCall(env, tok, 'POST', `${conn.igUserId}/media_publish`, { creation_id: container })).id;
      }
    } catch (err) { errors.push(`Instagram: ${err.message}`); }
  }
  // ---- Facebook Page ----
  if (post.toFacebook && !post.fbPostId) {
    try {
      let r;
      if (!media.length) r = await metaCall(env, tok, 'POST', `${conn.pageId}/feed`, { message: post.caption });
      else if (post.kind === 'reel' || /\.(mp4|mov)$/i.test(media[0])) r = await metaCall(env, tok, 'POST', `${conn.pageId}/videos`, { file_url: media[0], description: post.caption });
      else if (media.length > 1) {
        const ids = [];
        for (const url of media.slice(0, 10)) ids.push((await metaCall(env, tok, 'POST', `${conn.pageId}/photos`, { url, published: false })).id);
        r = await metaCall(env, tok, 'POST', `${conn.pageId}/feed`, { message: post.caption, attached_media: ids.map((id) => ({ media_fbid: id })) });
      } else r = await metaCall(env, tok, 'POST', `${conn.pageId}/photos`, { url: media[0], caption: post.caption });
      set.fb_post_id = r.post_id || r.id;
    } catch (err) { errors.push(`Facebook: ${err.message}`); }
  }
  const igDone = !post.toInstagram || post.igMediaId || set.ig_media_id;
  const fbDone = !post.toFacebook || post.fbPostId || set.fb_post_id;
  if (set.status !== 'publishing') set.status = igDone && fbDone ? 'published' : (set.ig_media_id || set.fb_post_id || post.igMediaId || post.fbPostId) ? 'partial' : 'failed';
  if (set.status === 'publishing' && errors.length && !set.ig_container_id && !row.ig_container_id) set.status = 'failed';
  set.error = errors.join(' · ') || null;
  set.updated_at = nowIso();
  await env.DB.prepare(`UPDATE scheduled_posts SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).bind(...Object.values(set), row.id).run();
  // Pre-attached Comment-to-DM rule goes live with the post.
  const rule = post.rule;
  if (rule?.dmText && (set.ig_media_id || set.fb_post_id)) {
    for (const [channel, mediaId] of [['instagram', set.ig_media_id], ['facebook', set.fb_post_id]]) {
      if (!mediaId) continue;
      await env.DB.prepare('INSERT INTO comment_rules (id, tenant_id, channel, media_id, media_caption, media_thumb, keywords, public_reply, dm_text, follow_gate, follow_gate_text, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)')
        .bind(newId(), row.tenant_id, channel, mediaId, clip(post.caption, 120), media[0] || null, JSON.stringify(rule.keywords || []), clip(rule.publicReply, 500), clip(rule.dmText, 900), rule.followGate && channel === 'instagram' ? 1 : 0, rule.followGateText || null, nowIso()).run();
    }
  }
  await publish(env, row.tenant_id, 'post:update', { id: row.id, status: set.status });
  return { status: set.status, error: set.error };
}

export async function publishDuePosts(env) {
  const { results } = await env.DB.prepare("SELECT * FROM scheduled_posts WHERE (status = 'scheduled' AND publish_at <= ?) OR (status = 'publishing' AND updated_at < ?) ORDER BY publish_at LIMIT 10")
    .bind(nowIso(), new Date(Date.now() - 60e3).toISOString()).all();
  for (const row of results) {
    await env.DB.prepare("UPDATE scheduled_posts SET status = 'publishing', updated_at = ? WHERE id = ?").bind(nowIso(), row.id).run();
    try { await publishPost(env, row); } catch (err) {
      await env.DB.prepare("UPDATE scheduled_posts SET status = 'failed', error = ?, updated_at = ? WHERE id = ?").bind(clip(err.message, 500), nowIso(), row.id).run();
    }
  }
}

// ================= Ads Hub (Marketing API) =================
export const AD_GOALS = {
  whatsapp: { label: 'Click-to-WhatsApp', objective: 'OUTCOME_ENGAGEMENT', destination: 'WHATSAPP', optimization: 'CONVERSATIONS', cta: 'WHATSAPP_MESSAGE' },
  instagram_dm: { label: 'Click-to-Instagram DM', objective: 'OUTCOME_ENGAGEMENT', destination: 'INSTAGRAM_DIRECT', optimization: 'CONVERSATIONS', cta: 'INSTAGRAM_MESSAGE' },
  lead_form: { label: 'Instant Lead Form', objective: 'OUTCOME_LEADS', destination: 'ON_AD', optimization: 'LEAD_GENERATION', cta: 'SIGN_UP' },
};
export function rowToAd(r) {
  if (!r) return null;
  return { _id: r.id, name: r.name, goal: r.goal, dailyBudget: r.daily_budget, targeting: json(r.targeting, {}), creative: json(r.creative, {}),
    campaignId: r.campaign_id, adsetId: r.adset_id, adId: r.ad_id, status: r.status, error: r.error, insights: json(r.insights, {}), insightsAt: r.insights_at, createdAt: r.created_at };
}

/** Validates the 3-step launcher input. */
export function cleanAdInput(b) {
  const errors = [];
  const goal = AD_GOALS[b.goal] ? b.goal : null; if (!goal) errors.push('Pick a goal.');
  const dailyBudget = Math.round(Number(b.dailyBudget)); if (!(dailyBudget >= 100 && dailyBudget <= 1000000)) errors.push('Daily budget must be at least 100 (e.g. ₹500).');
  const ageMin = Math.max(18, Math.min(65, Number(b.ageMin) || 18)); const ageMax = Math.max(ageMin, Math.min(65, Number(b.ageMax) || 65));
  const radius = Math.max(1, Math.min(80, Number(b.radiusKm) || 10));
  const city = clip(String(b.city || '').trim(), 120); if (!city && !(Number.isFinite(Number(b.latitude)) && Number.isFinite(Number(b.longitude)))) errors.push('Enter the city / area to target.');
  const primary = clip(String(b.primary || '').trim(), 1000); if (!primary) errors.push('Write the ad text (or generate it with AI).');
  const mediaUrl = String(b.mediaUrl || '').trim(); if (!/^https:\/\//.test(mediaUrl)) errors.push('Add a photo or video for the ad.');
  if (goal === 'lead_form' && !/^\d+$/.test(String(b.leadFormId || ''))) errors.push('Pick the instant form for a Lead Form ad.');
  return { errors, value: { name: clip(b.name || `${AD_GOALS[goal]?.label || 'Ad'} · ${city || 'area'} · ${new Date().toISOString().slice(0, 10)}`, 200), goal, dailyBudget,
    targeting: { city, latitude: Number(b.latitude) || null, longitude: Number(b.longitude) || null, radiusKm: radius, ageMin, ageMax, housing: !!b.housing },
    creative: { primary, headline: clip(b.headline, 80), description: clip(b.description, 60), mediaUrl, isVideo: /\.(mp4|mov)(\?|$)/i.test(mediaUrl) || b.isVideo === true, leadFormId: b.leadFormId ? String(b.leadFormId) : null, greeting: clip(b.greeting, 300) } } };
}

/** Creates Campaign → Ad set → Creative → Ad on Facebook + Instagram, then switches them on. */
export async function launchAd(env, tenant, conn, input) {
  const g = AD_GOALS[input.goal];
  if (!conn?.adAccountId) throw new Error('Pick an ad account in Meta connection first.');
  if (!conn.pageId) throw new Error('Connect a Facebook Page first (ads run from your Page).');
  const tok = await userToken(env, conn);
  const act = conn.adAccountId.startsWith('act_') ? conn.adAccountId : `act_${conn.adAccountId}`;
  const t = input.targeting;
  let lat = t.latitude; let lng = t.longitude;
  if ((lat == null || lng == null) && t.city) { const pt = await geocode(env, t.city).catch(() => null); if (pt) { lat = pt.latitude ?? pt.lat; lng = pt.longitude ?? pt.lon ?? pt.lng; } }
  if (lat == null || lng == null) throw new Error(`Could not find "${t.city}" on the map. Try "Area, City".`);
  const id = newId(); const now = nowIso();
  await env.DB.prepare('INSERT INTO ad_launches (id, tenant_id, name, goal, daily_budget, targeting, creative, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, tenant._id, input.name, input.goal, input.dailyBudget, JSON.stringify({ ...t, latitude: lat, longitude: lng }), JSON.stringify(input.creative), 'draft', now, now).run();
  const save = (cols) => env.DB.prepare(`UPDATE ad_launches SET ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).bind(...Object.values(cols), nowIso(), id).run();
  try {
    const campaign = await metaCall(env, tok, 'POST', `${act}/campaigns`, { name: input.name, objective: g.objective, status: 'PAUSED', buying_type: 'AUCTION', special_ad_categories: t.housing ? ['HOUSING'] : [], is_adset_budget_sharing_enabled: false });
    await save({ campaign_id: campaign.id });
    const targeting = {
      geo_locations: { custom_locations: [{ latitude: lat, longitude: lng, radius: t.radiusKm, distance_unit: 'kilometer' }] },
      age_min: t.housing ? 18 : t.ageMin, age_max: t.housing ? 65 : t.ageMax,
      publisher_platforms: ['facebook', 'instagram'], targeting_automation: { advantage_audience: 0 },
    };
    const promoted = g.destination === 'WHATSAPP' ? { page_id: conn.pageId, whatsapp_phone_number: tenant.profile?.contactPhone || undefined } : { page_id: conn.pageId };
    const adset = await metaCall(env, tok, 'POST', `${act}/adsets`, {
      name: `${input.name} · ad set`, campaign_id: campaign.id, daily_budget: input.dailyBudget * 100, billing_event: 'IMPRESSIONS', optimization_goal: g.optimization,
      bid_strategy: 'LOWEST_COST_WITHOUT_CAP', destination_type: g.destination, promoted_object: promoted, targeting, status: 'ACTIVE',
    });
    await save({ adset_id: adset.id });
    const c = input.creative;
    const cta = g.cta === 'SIGN_UP' ? { type: 'SIGN_UP', value: { lead_gen_form_id: c.leadFormId } }
      : g.cta === 'WHATSAPP_MESSAGE' ? { type: 'WHATSAPP_MESSAGE', value: { app_destination: 'WHATSAPP' } } : { type: 'INSTAGRAM_MESSAGE', value: { app_destination: 'INSTAGRAM_DIRECT' } };
    const link = g.cta === 'WHATSAPP_MESSAGE' ? 'https://api.whatsapp.com/send' : g.cta === 'SIGN_UP' ? 'http://fb.me/' : `https://www.instagram.com/${conn.igUsername || ''}`;
    let story;
    if (c.isVideo) {
      const video = await metaCall(env, tok, 'POST', `${act}/advideos`, { file_url: c.mediaUrl, name: input.name });
      story = { page_id: conn.pageId, ...(conn.igUserId ? { instagram_user_id: conn.igUserId } : {}), video_data: { video_id: video.id, message: c.primary, title: c.headline || undefined, call_to_action: { ...cta, value: { ...cta.value, ...(g.cta === 'SIGN_UP' ? { link } : {}) } }, image_url: c.thumbUrl || undefined } };
    } else {
      story = { page_id: conn.pageId, ...(conn.igUserId ? { instagram_user_id: conn.igUserId } : {}), link_data: { link, message: c.primary, name: c.headline || undefined, description: c.description || undefined, picture: c.mediaUrl, call_to_action: cta } };
    }
    const creative = await metaCall(env, tok, 'POST', `${act}/adcreatives`, { name: `${input.name} · creative`, object_story_spec: story });
    await save({ creative_id: creative.id });
    const ad = await metaCall(env, tok, 'POST', `${act}/ads`, { name: input.name, adset_id: adset.id, creative: { creative_id: creative.id }, status: 'ACTIVE' });
    await metaCall(env, tok, 'POST', campaign.id, { status: 'ACTIVE' });
    await save({ ad_id: ad.id, status: 'active', error: null });
  } catch (err) {
    await save({ status: 'failed', error: clip(err.message, 600) });
    throw err;
  }
  return rowToAd(await env.DB.prepare('SELECT * FROM ad_launches WHERE id = ?').bind(id).first());
}

const LEAD_ACTIONS = ['lead', 'onsite_conversion.lead_grouped', 'onsite_conversion.messaging_conversation_started_7d', 'leadgen_grouped'];
export async function refreshInsights(env, tenantId) {
  const conn = await getConnection(env, tenantId); if (!conn?._userTokenEnc) return [];
  const tok = await userToken(env, conn);
  const { results } = await env.DB.prepare("SELECT * FROM ad_launches WHERE tenant_id = ? AND campaign_id IS NOT NULL AND status != 'failed' ORDER BY created_at DESC LIMIT 50").bind(tenantId).all();
  for (const r of results) {
    try {
      const ins = (await metaCall(env, tok, 'GET', `${r.campaign_id}/insights`, { fields: 'spend,impressions,clicks,actions,cpm', date_preset: 'maximum' })).data?.[0] || {};
      const leads = (ins.actions || []).filter((a) => LEAD_ACTIONS.includes(a.action_type)).reduce((n, a) => Math.max(n, Number(a.value) || 0), 0);
      const camp = await metaCall(env, tok, 'GET', r.campaign_id, { fields: 'effective_status' }).catch(() => ({}));
      const status = camp.effective_status === 'PAUSED' || camp.effective_status === 'CAMPAIGN_PAUSED' ? 'paused' : camp.effective_status === 'ACTIVE' ? 'active' : r.status;
      await env.DB.prepare('UPDATE ad_launches SET insights = ?, insights_at = ?, status = ? WHERE id = ?').bind(JSON.stringify({ spend: Number(ins.spend) || 0, impressions: Number(ins.impressions) || 0, clicks: Number(ins.clicks) || 0, leads, effective: camp.effective_status || null }), nowIso(), status, r.id).run();
    } catch (err) { console.warn('[Ads] insights failed:', err.message); }
  }
  return listAds(env, tenantId);
}

/** Ads with Spend → Leads (Meta) → Qualified → Closed (from the CRM, matched by ad id). */
export async function listAds(env, tenantId) {
  const { results } = await env.DB.prepare('SELECT * FROM ad_launches WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100').bind(tenantId).all();
  const ads = results.map(rowToAd);
  const adIds = ads.map((a) => a.adId).filter(Boolean);
  const funnel = {};
  if (adIds.length) {
    const { results: rows } = await env.DB.prepare(`SELECT ad_id, stage, COUNT(*) AS n FROM contacts WHERE tenant_id = ? AND ad_id IN (${adIds.map(() => '?').join(',')}) GROUP BY ad_id, stage`).bind(tenantId, ...adIds).all();
    for (const r of rows) (funnel[r.ad_id] ||= {})[r.stage] = r.n;
  }
  return ads.map((a) => {
    const f = funnel[a.adId] || {};
    const crmLeads = Object.values(f).reduce((s, n) => s + n, 0);
    const leads = Math.max(a.insights.leads || 0, crmLeads);
    return { ...a, funnel: { leads, qualified: (f.qualified || 0) + (f.booked || 0) + (f.won || 0), closed: f.won || 0 }, cpl: leads ? (a.insights.spend || 0) / leads : null };
  });
}

export async function setAdStatus(env, tenantId, adRowId, active) {
  const conn = await getConnection(env, tenantId); const tok = await userToken(env, conn);
  const r = await env.DB.prepare('SELECT * FROM ad_launches WHERE id = ? AND tenant_id = ?').bind(adRowId, tenantId).first();
  if (!r?.campaign_id) throw new Error('This ad was not created on Meta.');
  await metaCall(env, tok, 'POST', r.campaign_id, { status: active ? 'ACTIVE' : 'PAUSED' });
  await env.DB.prepare('UPDATE ad_launches SET status = ?, updated_at = ? WHERE id = ?').bind(active ? 'active' : 'paused', nowIso(), r.id).run();
}
export async function setAdBudget(env, tenantId, adRowId, budget) {
  const b = Math.round(Number(budget)); if (!(b >= 100)) throw new Error('Daily budget must be at least 100.');
  const conn = await getConnection(env, tenantId); const tok = await userToken(env, conn);
  const r = await env.DB.prepare('SELECT * FROM ad_launches WHERE id = ? AND tenant_id = ?').bind(adRowId, tenantId).first();
  if (!r?.adset_id) throw new Error('This ad was not created on Meta.');
  await metaCall(env, tok, 'POST', r.adset_id, { daily_budget: b * 100 });
  await env.DB.prepare('UPDATE ad_launches SET daily_budget = ?, updated_at = ? WHERE id = ?').bind(b, nowIso(), r.id).run();
}

/** Ad account balance / status for the top bar. */
export async function adAccountSummary(env, conn) {
  if (!conn?.adAccountId) return null;
  const tok = await userToken(env, conn);
  const act = conn.adAccountId.startsWith('act_') ? conn.adAccountId : `act_${conn.adAccountId}`;
  const a = await metaCall(env, tok, 'GET', act, { fields: 'name,account_status,balance,amount_spent,currency,spend_cap,disable_reason,funding_source_details' });
  await saveConnection(env, conn.tenantId, { adAccountStatus: a.account_status, billingCheckedAt: nowIso() });
  return { name: a.name, status: a.account_status, statusText: AD_STATUS[a.account_status] || String(a.account_status), bad: AD_STATUS_BAD.has(a.account_status), currency: a.currency,
    balance: Number(a.balance || 0) / 100, amountSpent: Number(a.amount_spent || 0) / 100, spendCap: a.spend_cap ? Number(a.spend_cap) / 100 : null, funding: a.funding_source_details?.display_string || null };
}

// ================= Conversions API =================
const CAPI_EVENTS = { qualified: 'QualifiedLead', booked: 'Schedule', won: 'Purchase' };
/** Sends the CRM stage change back to Meta so ads optimise for real customers. Once per contact per event. */
export async function sendCapiForStage(env, tenant, contact, stage) {
  const eventName = CAPI_EVENTS[stage]; if (!eventName) return { skipped: 'stage' };
  if (contact.capiSent?.[eventName]) return { skipped: 'already sent' };
  const conn = await getConnection(env, tenant._id);
  if (!conn?.datasetId) return { skipped: 'no dataset' };
  const tok = await userToken(env, conn).catch(() => null) || await tenantAccessToken(env, tenant);
  const event = { event_name: eventName, event_time: Math.floor(Date.now() / 1000), event_id: `${contact._id}:${eventName}` };
  if (contact.ctwaClid) Object.assign(event, { action_source: 'business_messaging', messaging_channel: 'whatsapp', user_data: { whatsapp_business_account_id: tenant.wabaId, ctwa_clid: contact.ctwaClid } });
  else if (contact.leadgenId) Object.assign(event, { action_source: 'system_generated', custom_data: { event_source: 'crm', lead_event_source: 'Bluxury CRM' }, user_data: { lead_id: Number(contact.leadgenId) } });
  else {
    const ud = {};
    if (contact.waPhone) ud.ph = [await sha256Hex(contact.waPhone)];
    if (contact.email) ud.em = [await sha256Hex(String(contact.email).trim().toLowerCase())];
    if (!Object.keys(ud).length) return { skipped: 'no identifiers' };
    Object.assign(event, { action_source: 'system_generated', user_data: ud });
  }
  if (eventName === 'Purchase') event.custom_data = { ...(event.custom_data || {}), currency: conn.adCurrency || 'INR', value: Number(contact.value) || 0 };
  const res = await metaCall(env, tok, 'POST', `${conn.datasetId}/events`, { data: [event] });
  await env.DB.prepare('UPDATE contacts SET capi_sent = json_set(capi_sent, ?, ?) WHERE id = ?').bind(`$.${eventName}`, nowIso(), contact._id).run();
  return { sent: eventName, res };
}

// ================= Billing watch =================
export const WA_PAYMENT_ERRORS = new Set([131042]);
export async function noteWhatsAppBilling(env, tenantId, err, status) {
  if (err && WA_PAYMENT_ERRORS.has(Number(err.code))) {
    await saveConnection(env, tenantId, { waBillingError: `${err.code}: ${err.error_data?.details || err.message || err.title || 'Payment method problem'}` });
    await publish(env, tenantId, 'billing:alert', { kind: 'whatsapp' });
  } else if (['delivered', 'read'].includes(String(status).toLowerCase())) {
    await env.DB.prepare('UPDATE meta_connections SET wa_billing_error = NULL WHERE tenant_id = ? AND wa_billing_error IS NOT NULL').bind(tenantId).run();
  }
}

/** Every 3 hours per business: ad account still active? (Disabled / payment due → red banner + phone alert.) */
export async function checkBilling(env) {
  const cutoff = new Date(Date.now() - 3 * 3600e3).toISOString();
  const { results } = await env.DB.prepare('SELECT * FROM meta_connections WHERE ad_account_id IS NOT NULL AND (billing_checked_at IS NULL OR billing_checked_at < ?) LIMIT 20').bind(cutoff).all();
  for (const r of results) {
    const conn = rowToConnection(r);
    try {
      const before = conn.adAccountStatus;
      const s = await adAccountSummary(env, conn);
      if (s?.bad && !AD_STATUS_BAD.has(before)) {
        await env.HUB.get(env.HUB.idFromName(conn.tenantId)).notify(conn.tenantId, 'broadcast', { title: '⚠️ Meta ads paused', body: `Your ad account is ${s.statusText}. Add funds on Meta Billing Hub to resume.`, url: '/#/ads', tag: 'ad-billing' }).catch(() => {});
      }
    } catch (err) { await saveConnection(env, conn.tenantId, { billingCheckedAt: nowIso() }); console.warn('[Billing] check failed:', err.message); }
  }
}

// ================= WhatsApp drips + booking reminders =================
const waClient = async (env, tenant, sentBy) => new WhatsAppClient(env, { accessToken: await tenantAccessToken(env, tenant), phoneNumberId: tenant.phoneNumberId }, { onSent: outboundRecorder(env, tenant._id, sentBy) });

export async function runDrips(env) {
  const { results: drips } = await env.DB.prepare('SELECT d.*, t.is_active FROM drips d JOIN tenants t ON t.id = d.tenant_id WHERE d.active = 1 AND t.is_active = 1').all();
  for (const d of drips) {
    const tenant = await getTenant(env, d.tenant_id); if (!tenant || String(tenant.phoneNumberId).startsWith('pending')) continue;
    let wa = null; let sent = 0;
    const steps = json(d.steps, []);
    for (const [i, step] of steps.entries()) {
      if (!step?.template) continue;
      const day = Math.max(0, Number(step.day) || 0);
      const from = new Date(Date.now() - (day + 1) * 864e5).toISOString(); const to = new Date(Date.now() - day * 864e5).toISOString();
      const seg = d.segment === 'not_replied' ? 'AND l.last_inbound_at IS NULL' : d.segment === 'all' ? '' : 'AND l.booked_at IS NULL';
      const { results: leads } = await env.DB.prepare(`SELECT l.phone, l.name FROM leads l WHERE l.tenant_id = ? AND l.status NOT IN ('COLD','CONVERTED') AND l.created_at >= ? AND l.created_at < ? ${seg}
        AND NOT EXISTS (SELECT 1 FROM drip_sends s WHERE s.drip_id = ? AND s.phone = l.phone AND s.step = ?) LIMIT 100`).bind(d.tenant_id, from, to, d.id, i).all();
      for (const l of leads) {
        const claim = await env.DB.prepare('INSERT OR IGNORE INTO drip_sends (drip_id, phone, step, status, created_at) VALUES (?, ?, ?, ?, ?)').bind(d.id, l.phone, i, 'sending', nowIso()).run();
        if (!claim.meta?.changes) continue;
        try {
          wa ||= await waClient(env, tenant, 'broadcast');
          const params = (step.params || []).map((p) => String(p).replace(/\{name\}/g, l.name || 'there').replace(/\{business\}/g, tenant.profile?.displayName || tenant.businessName));
          await wa.template(l.phone, step.template, params, step.language || 'en');
          await env.DB.prepare("UPDATE drip_sends SET status = 'sent' WHERE drip_id = ? AND phone = ? AND step = ?").bind(d.id, l.phone, i).run();
          sent++;
        } catch (err) {
          await env.DB.prepare('UPDATE drip_sends SET status = ? WHERE drip_id = ? AND phone = ? AND step = ?').bind(`failed: ${clip(err.text || err.message, 200)}`, d.id, l.phone, i).run();
        }
      }
    }
    if (sent) await env.DB.prepare('UPDATE drips SET sent = sent + ? WHERE id = ?').bind(sent, d.id).run();
  }
}

export async function runReminders(env) {
  const { results } = await env.DB.prepare("SELECT * FROM meta_connections WHERE json_extract(settings, '$.reminders.on') = 1").all();
  for (const r of results) {
    const conn = rowToConnection(r); const cfg = conn.settings.reminders || {};
    const hours = Math.max(1, Math.min(48, Number(cfg.hoursBefore) || 2));
    const tenant = await getTenant(env, conn.tenantId); if (!tenant?.isActive) continue;
    const { results: leads } = await env.DB.prepare(`SELECT l.* FROM leads l WHERE l.tenant_id = ? AND l.booked_at > ? AND l.booked_at <= ?
      AND NOT EXISTS (SELECT 1 FROM booking_reminders b WHERE b.tenant_id = l.tenant_id AND b.phone = l.phone AND b.booked_at = l.booked_at) LIMIT 50`)
      .bind(tenant._id, nowIso(), new Date(Date.now() + hours * 3600e3).toISOString()).all();
    let wa = null;
    for (const l of leads) {
      const claim = await env.DB.prepare('INSERT OR IGNORE INTO booking_reminders (tenant_id, phone, booked_at, sent_at) VALUES (?, ?, ?, ?)').bind(tenant._id, l.phone, l.booked_at, nowIso()).run();
      if (!claim.meta?.changes) continue;
      const when = new Date(l.booked_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      const vars = (s) => String(s || '').replace(/\{name\}/g, l.name || 'there').replace(/\{time\}/g, when).replace(/\{business\}/g, tenant.profile?.displayName || tenant.businessName);
      try {
        wa ||= await waClient(env, tenant, 'bot');
        const windowOpen = l.last_inbound_at && Date.now() - new Date(l.last_inbound_at) < 24 * 3600e3;
        if (windowOpen) await wa.text(l.phone, vars(cfg.text || 'Hi {name}, a reminder of your visit with {business} at {time}. Reply here if you need to change it. 🙏'));
        else if (cfg.template) await wa.template(l.phone, cfg.template, [l.name || 'there', when], cfg.language || 'en');
      } catch (err) { console.warn('[Reminders] failed:', err.message); }
    }
  }
}

/** Cron entry for everything in this module. */
export async function marketingTick(env) {
  const jobs = [
    ['posts', () => publishDuePosts(env)], ['drips', () => runDrips(env)], ['reminders', () => runReminders(env)], ['billing', () => checkBilling(env)],
  ];
  await Promise.all(jobs.map(([name, fn]) => fn().catch((err) => console.error(`[Marketing] ${name} failed:`, err.message))));
}

export { getContact, rowToTenant };
