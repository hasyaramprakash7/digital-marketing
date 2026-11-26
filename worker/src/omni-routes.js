// Dashboard API for the all-in-one marketing modules: Meta connect, omni-inbox, Instagram, Facebook,
// content scheduler, Ads Hub, CRM & bookings, shared AI brain, WhatsApp templates / drips, and website sign-up.
import { newId, encryptToken, generateApiKey, signWsTicket, verifyWsTicket } from './lib/crypto.js';
import { json, nowIso, normalizePhone, isValidPhone } from './lib/text.js';
import { getTenant, updateTenant, insertTenant, publicTenant, upsertLead, updateLeads, rowToLead, getTenantByPhoneNumberId, tenantAccessToken } from './lib/db.js';
import { publish } from './lib/chatlog.js';
import { validateAi } from './lib/flow.js';
import { flowFromTemplate, getTemplate } from './lib/templates.js';
import {
  metaCall, exchangeCode, longLived, discoverAssets, getConnection, saveConnection, publicConnection, disconnect, subscribePage, userToken, pageToken,
  BILLING_LINKS, AD_STATUS, AD_STATUS_BAD, graphVersion,
} from './lib/meta.js';
import {
  STAGES, rowToContact, getContact, touchContact, syncWhatsAppContacts, listThreads, getThread, threadMessages, replyInThread,
} from './lib/social.js';
import {
  aiWrite, rowToPost, publishPost, AD_GOALS, cleanAdInput, launchAd, listAds, refreshInsights, setAdStatus, setAdBudget, adAccountSummary, sendCapiForStage,
} from './lib/marketing.js';

const clip = (s, n) => String(s ?? '').slice(0, n);
const isUuid = (s) => /^[0-9a-f-]{32,36}$/i.test(String(s || ''));
const MEDIA_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov' };

export function registerOmni(app, { tenantAccess, requireAdmin, fail, limited, clientIp }) {
  const T = '/api/omni/:tid';
  const tid = (c) => c.req.param('tid');
  const body = (c) => c.req.json().catch(() => ({}));
  const metaFail = (c, err) => fail(c, err.status === 0 ? 502 : 400, err.message, { code: err.code || null });

  // ---------------- overview / setup checklist ----------------
  app.get(`${T}/summary`, tenantAccess(), async (c) => {
    const id = tid(c);
    const [tenant, conn, counts] = await Promise.all([
      getTenant(c.env, id), getConnection(c.env, id),
      c.env.DB.batch([
        c.env.DB.prepare('SELECT channel, SUM(unread > 0) AS unread, COUNT(*) AS n FROM social_threads WHERE tenant_id = ? GROUP BY channel').bind(id),
        c.env.DB.prepare('SELECT stage, COUNT(*) AS n FROM contacts WHERE tenant_id = ? GROUP BY stage').bind(id),
        c.env.DB.prepare("SELECT COUNT(*) AS n FROM scheduled_posts WHERE tenant_id = ? AND status = 'scheduled'").bind(id),
        c.env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(json_extract(insights, '$.spend')), 0) AS spend FROM ad_launches WHERE tenant_id = ? AND status = 'active'").bind(id),
        c.env.DB.prepare('SELECT COUNT(*) AS n FROM knowledge WHERE tenant_id = ?').bind(id),
        c.env.DB.prepare('SELECT COUNT(*) AS n FROM comment_rules WHERE tenant_id = ? AND active = 1').bind(id),
      ]),
    ]);
    const [threads, stages, posts, ads, kb, rules] = counts.map((r) => r.results);
    const pc = publicConnection(conn);
    const alerts = [];
    if (conn?.waBillingError) alerts.push({ kind: 'whatsapp', text: 'Your WhatsApp payment method failed — template messages are paused.', detail: conn.waBillingError, link: BILLING_LINKS.whatsapp });
    if (conn?.adAccountStatus && AD_STATUS_BAD.has(conn.adAccountStatus)) alerts.push({ kind: 'ads', text: `Your Meta ad account is ${AD_STATUS[conn.adAccountStatus]} — ads are paused.`, link: BILLING_LINKS.ads(conn.adAccountId) });
    const waReady = tenant && !String(tenant.phoneNumberId).startsWith('pending');
    return c.json({ success: true, connection: pc, alerts, billingLinks: { hub: BILLING_LINKS.hub, ads: conn?.adAccountId ? BILLING_LINKS.ads(conn.adAccountId) : BILLING_LINKS.hub },
      setup: { profile: !!(tenant?.profile?.about || tenant?.profile?.services), meta: !!pc?.pageId, whatsapp: waReady, knowledge: kb[0].n > 0, ads: !!pc?.adAccountId },
      counts: { threads, stages: Object.fromEntries(stages.map((s) => [s.stage, s.n])), scheduledPosts: posts[0].n, activeAds: ads[0].n, adSpend: ads[0].spend, knowledge: kb[0].n, rules: rules[0].n } });
  });

  // ---------------- Meta connect (Facebook Login for Business / Embedded Signup) ----------------
  app.get(`${T}/meta/config`, tenantAccess(), (c) => c.json({ success: true, appId: c.env.META_APP_ID || null, configId: c.env.META_CONFIG_ID || null, waConfigId: c.env.META_WA_CONFIG_ID || null, version: graphVersion(c.env) }));

  /** { code } from the popup, or { accessToken } pasted by an admin / owner → assets to pick from. */
  app.post(`${T}/meta/connect`, tenantAccess(), async (c) => {
    const b = await body(c); const id = tid(c);
    let token = String(b.accessToken || '').trim(); let expires = null;
    try {
      if (b.reuse && !b.code && !token) {
        // "Choose Page / ad account" again with the token already saved.
        const assets = await discoverAssets(c.env, await userToken(c.env, await getConnection(c.env, id)));
        return c.json({ success: true, pages: assets.pages, adAccounts: assets.adAccounts, warnings: assets.errors });
      }
      if (b.code) { const r = await exchangeCode(c.env, String(b.code), typeof b.redirectUri === 'string' && b.redirectUri.startsWith(new URL(c.req.url).origin) ? b.redirectUri : undefined); token = r.access_token; expires = r.expires_in; }
      if (!token) return fail(c, 400, 'Sign in with Facebook or paste an access token.');
      const ll = await longLived(c.env, token); token = ll.access_token; expires = ll.expires_in || expires;
      await saveConnection(c.env, id, { userToken: token, tokenExpiresAt: expires ? new Date(Date.now() + expires * 1000).toISOString() : null });
      // WhatsApp from Embedded Signup: the number and account chosen in the popup.
      const wa = { wabaId: String(b.wabaId || '').trim(), phoneNumberId: String(b.phoneNumberId || '').trim() };
      let waResult = null;
      if (b.useWhatsApp !== false && /^\d+$/.test(wa.phoneNumberId) && /^\d+$/.test(wa.wabaId)) {
        const other = await getTenantByPhoneNumberId(c.env, wa.phoneNumberId);
        if (other && other._id !== id) waResult = { ok: false, error: 'That WhatsApp number is already connected to another business.' };
        else {
          await updateTenant(c.env, id, { wabaId: wa.wabaId, phoneNumberId: wa.phoneNumberId, accessTokenEnc: await encryptToken(c.env.TOKEN_ENCRYPTION_KEY, token) });
          const callback = `${new URL(c.req.url).origin}/webhook`;
          const sub = await metaCall(c.env, token, 'POST', `${wa.wabaId}/subscribed_apps`, { override_callback_uri: callback, verify_token: c.env.WHATSAPP_VERIFY_TOKEN }).then(() => true).catch((e) => e.message);
          let reg = null;
          if (/^\d{6}$/.test(String(b.pin || ''))) reg = await metaCall(c.env, token, 'POST', `${wa.phoneNumberId}/register`, { messaging_product: 'whatsapp', pin: String(b.pin) }).then(() => true).catch((e) => e.message);
          waResult = { ok: true, subscribed: sub, registered: reg };
        }
      }
      const assets = await discoverAssets(c.env, token);
      return c.json({ success: true, pages: assets.pages, adAccounts: assets.adAccounts, warnings: assets.errors, whatsapp: waResult });
    } catch (err) { return metaFail(c, err); }
  });

  /** Facebook Login by redirect: a signed, 10-minute state ties the callback to this business. */
  const callbackUrl = (c) => `${new URL(c.req.url).origin}/auth/meta/callback`;
  app.get(`${T}/meta/oauth-url`, tenantAccess(), async (c) => {
    if (!c.env.META_APP_ID || !c.env.META_CONFIG_ID) return fail(c, 400, 'Facebook Login is not configured.');
    const state = `${tid(c)}~${await signWsTicket(c.env, `meta:${tid(c)}`, 600)}`;
    const url = `https://www.facebook.com/${graphVersion(c.env)}/dialog/oauth?${new URLSearchParams({ client_id: c.env.META_APP_ID, config_id: c.env.META_CONFIG_ID, response_type: 'code', override_default_response_type: 'true', redirect_uri: callbackUrl(c), state })}`;
    return c.json({ success: true, url });
  });
  app.get('/auth/meta/callback', async (c) => {
    const { code, state = '', error_description: why } = c.req.query();
    const [id, ticket] = state.split('~');
    const back = (q) => c.redirect(`/?meta=${q}#/setup`);
    if (!code) return back(encodeURIComponent(why || 'cancelled'));
    if (!isUuid(id) || !(await verifyWsTicket(c.env, ticket, `meta:${id}`))) return back('expired');
    try {
      const r = await exchangeCode(c.env, code, callbackUrl(c));
      const ll = await longLived(c.env, r.access_token);
      const expires = ll.expires_in || r.expires_in;
      await saveConnection(c.env, id, { userToken: ll.access_token, tokenExpiresAt: expires ? new Date(Date.now() + expires * 1000).toISOString() : null });
      // One Page / one ad account: pick them straight away.
      const assets = await discoverAssets(c.env, ll.access_token);
      const page = assets._pages.length === 1 ? assets._pages[0] : null;
      const fields = {};
      if (page?.access_token) {
        Object.assign(fields, { pageId: page.id, pageName: page.name, pageToken: page.access_token, igUserId: page.instagram_business_account?.id || null, igUsername: page.instagram_business_account?.username || null });
        fields.webhooksOk = await subscribePage(c.env, page.id, page.access_token).then(() => true).catch(() => false);
      }
      if (assets.adAccounts.length === 1) { const a = assets.adAccounts[0]; Object.assign(fields, { adAccountId: a.id, adAccountName: a.name, adCurrency: a.currency, adAccountStatus: a.status }); }
      if (Object.keys(fields).length) await saveConnection(c.env, id, fields);
      return back('connected');
    } catch (err) { console.error('[Meta] callback failed:', err.message); return back(encodeURIComponent(err.message.slice(0, 120))); }
  });

  app.post(`${T}/meta/select`, tenantAccess(), async (c) => {
    const b = await body(c); const id = tid(c);
    const conn = await getConnection(c.env, id);
    try {
      const token = await userToken(c.env, conn);
      const assets = await discoverAssets(c.env, token);
      const fields = {};
      if (b.pageId) {
        const page = assets._pages.find((p) => p.id === String(b.pageId));
        if (!page?.access_token) return fail(c, 400, 'That Page was not found or you do not manage it.');
        Object.assign(fields, { pageId: page.id, pageName: page.name, pageToken: page.access_token, igUserId: page.instagram_business_account?.id || null, igUsername: page.instagram_business_account?.username || null });
        fields.webhooksOk = await subscribePage(c.env, page.id, page.access_token).then(() => true).catch((e) => { console.warn('[Meta] page subscribe failed:', e.message); return false; });
      }
      if (b.adAccountId) {
        const a = assets.adAccounts.find((x) => x.id === String(b.adAccountId));
        if (!a) return fail(c, 400, 'That ad account was not found.');
        Object.assign(fields, { adAccountId: a.id, adAccountName: a.name, adCurrency: a.currency, adAccountStatus: a.status });
      }
      if (b.datasetId !== undefined) fields.datasetId = /^\d+$/.test(String(b.datasetId)) ? String(b.datasetId) : null;
      const saved = await saveConnection(c.env, id, fields);
      return c.json({ success: true, connection: publicConnection(saved) });
    } catch (err) { return metaFail(c, err); }
  });

  /** Creates (or reads) the Conversions API dataset for this WhatsApp account. */
  app.post(`${T}/meta/dataset`, tenantAccess(), async (c) => {
    const tenant = await getTenant(c.env, tid(c)); const conn = await getConnection(c.env, tid(c));
    if (!tenant?.wabaId) return fail(c, 400, 'Connect WhatsApp first.');
    try {
      const token = await userToken(c.env, conn).catch(() => tenantAccessToken(c.env, tenant));
      const existing = await metaCall(c.env, token, 'GET', `${tenant.wabaId}/dataset`).catch(() => null);
      const datasetId = existing?.data?.[0]?.id || existing?.id || (await metaCall(c.env, token, 'POST', `${tenant.wabaId}/dataset`)).id;
      const saved = await saveConnection(c.env, tid(c), { datasetId: String(datasetId) });
      return c.json({ success: true, connection: publicConnection(saved) });
    } catch (err) { return metaFail(c, err); }
  });

  app.delete(`${T}/meta`, tenantAccess(), async (c) => { await disconnect(c.env, tid(c)); return c.json({ success: true }); });

  const SETTING_KEYS = ['messengerAi', 'igAi', 'storyReplies', 'mentions'];
  app.put(`${T}/settings`, tenantAccess(), async (c) => {
    const b = await body(c); const conn = await getConnection(c.env, tid(c));
    if (!conn) return fail(c, 400, 'Connect your Meta account first.');
    const s = { ...conn.settings };
    for (const k of SETTING_KEYS) if (k in b) s[k] = !!b[k];
    for (const k of ['storyReplyText', 'mentionText']) if (k in b) s[k] = clip(b[k], 900);
    if (b.reminders) s.reminders = { on: b.reminders.on ? 1 : 0, hoursBefore: Math.max(1, Math.min(48, Number(b.reminders.hoursBefore) || 2)), text: clip(b.reminders.text, 900), template: /^[a-z0-9_]{1,200}$/.test(b.reminders.template || '') ? b.reminders.template : '', language: clip(b.reminders.language || 'en', 10) };
    const saved = await saveConnection(c.env, tid(c), { settings: s });
    return c.json({ success: true, connection: publicConnection(saved) });
  });

  /** Up to 4 tappable starter questions for new Instagram / Messenger chats. */
  app.post(`${T}/icebreakers`, tenantAccess(), async (c) => {
    const b = await body(c); const conn = await getConnection(c.env, tid(c));
    const qs = (Array.isArray(b.questions) ? b.questions : []).map((q) => clip(String(q).trim(), 80)).filter(Boolean).slice(0, 4);
    try {
      const tok = await pageToken(c.env, conn);
      const ice = [{ call_to_actions: qs.map((q) => ({ question: q, payload: `ICE:${q}` })), locale: 'default' }];
      if (b.channel === 'instagram') await metaCall(c.env, tok, 'POST', 'me/messenger_profile', { platform: 'instagram', ice_breakers: ice });
      else await metaCall(c.env, tok, 'POST', 'me/messenger_profile', { ice_breakers: ice });
      const s = { ...conn.settings, [`${b.channel === 'instagram' ? 'ig' : 'fb'}Icebreakers`]: qs };
      await saveConnection(c.env, tid(c), { settings: s });
      return c.json({ success: true, questions: qs });
    } catch (err) { return metaFail(c, err); }
  });

  // ---------------- omni-inbox (Instagram + Messenger threads; WhatsApp uses /api/chats) ----------------
  app.get(`${T}/threads`, tenantAccess(), async (c) => {
    const q = c.req.query();
    return c.json({ success: true, data: await listThreads(c.env, tid(c), { channel: ['instagram', 'facebook'].includes(q.channel) ? q.channel : '', unread: q.unread === '1', hot: q.hot === '1', search: clip(q.search, 60) }) });
  });
  app.get(`${T}/threads/:thid/messages`, tenantAccess(), async (c) => {
    const thread = await getThread(c.env, tid(c), c.req.param('thid'));
    if (!thread) return fail(c, 404, 'Conversation not found');
    await c.env.DB.prepare('UPDATE social_threads SET unread = 0 WHERE id = ?').bind(thread._id).run();
    const contact = thread.contactId ? await getContact(c.env, tid(c), thread.contactId) : null;
    return c.json({ success: true, thread, contact, messages: await threadMessages(c.env, tid(c), thread._id, 200) });
  });
  app.post(`${T}/threads/:thid/messages`, tenantAccess(), async (c) => {
    const b = await body(c); const text = String(b.text || '').trim();
    if (!text) return fail(c, 400, 'Type a message.');
    const thread = await getThread(c.env, tid(c), c.req.param('thid'));
    if (!thread) return fail(c, 404, 'Conversation not found');
    if (!thread.lastInboundAt || Date.now() - new Date(thread.lastInboundAt) > 24 * 3600e3) return fail(c, 400, 'Meta only allows replies within 24 hours of the customer\'s last message.');
    const conn = await getConnection(c.env, tid(c));
    try {
      // A person replying takes over from the AI for this chat.
      await c.env.DB.prepare('UPDATE social_threads SET ai_paused = 1 WHERE id = ?').bind(thread._id).run();
      const msg = await replyInThread(c.env, tid(c), conn, thread, text, 'agent');
      return c.json({ success: true, message: msg });
    } catch (err) { return metaFail(c, err); }
  });
  app.patch(`${T}/threads/:thid`, tenantAccess(), async (c) => {
    const b = await body(c); const sets = []; const vals = [];
    if ('aiPaused' in b) { sets.push('ai_paused = ?'); vals.push(b.aiPaused ? 1 : 0); }
    if ('hot' in b) { sets.push('hot = ?'); vals.push(b.hot ? 1 : 0); }
    if (sets.length) await c.env.DB.prepare(`UPDATE social_threads SET ${sets.join(', ')} WHERE tenant_id = ? AND id = ?`).bind(...vals, tid(c), c.req.param('thid')).run();
    const thread = await getThread(c.env, tid(c), c.req.param('thid'));
    await publish(c.env, tid(c), 'social:thread', { thread });
    return c.json({ success: true, thread });
  });

  // ---------------- CRM ----------------
  app.get(`${T}/contacts`, tenantAccess(), async (c) => {
    await syncWhatsAppContacts(c.env, tid(c));
    const q = c.req.query(); const where = ['tenant_id = ?']; const vals = [tid(c)];
    if (q.search) { where.push('(name LIKE ? OR wa_phone LIKE ? OR source LIKE ?)'); vals.push(`%${q.search}%`, `%${q.search}%`, `%${q.search}%`); }
    if (q.channel) { where.push('source_channel = ?'); vals.push(q.channel); }
    const { results } = await c.env.DB.prepare(`SELECT * FROM contacts WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 600`).bind(...vals).all();
    return c.json({ success: true, stages: STAGES, data: results.map(rowToContact) });
  });
  app.get(`${T}/contacts/wa/:phone`, tenantAccess(), async (c) => {
    const phone = String(c.req.param('phone')).replace(/\D/g, '');
    const r = await c.env.DB.prepare('SELECT * FROM contacts WHERE tenant_id = ? AND wa_phone = ?').bind(tid(c), phone).first();
    return c.json({ success: true, contact: rowToContact(r) });
  });
  app.patch(`${T}/contacts/:cid`, tenantAccess(), async (c) => {
    const b = await body(c); const id = tid(c);
    let contact = await getContact(c.env, id, c.req.param('cid'));
    if (!contact && b.waPhone) contact = await touchContact(c.env, id, 'wa', normalizePhone(b.waPhone), { source: 'WhatsApp', sourceChannel: 'whatsapp' });
    if (!contact) return fail(c, 404, 'Contact not found');
    const sets = []; const vals = [];
    if (b.stage !== undefined) { if (!STAGES.includes(b.stage)) return fail(c, 400, 'Unknown stage'); sets.push('stage = ?'); vals.push(b.stage); }
    if (b.assignedTo !== undefined) { sets.push('assigned_to = ?'); vals.push(clip(b.assignedTo, 80) || null); }
    if (b.value !== undefined) { sets.push('value = ?'); vals.push(Number(b.value) || null); }
    if (b.notes !== undefined) { sets.push('notes = ?'); vals.push(clip(b.notes, 2000)); }
    if (b.name !== undefined) { sets.push('name = ?'); vals.push(clip(b.name, 120)); }
    if (sets.length) await c.env.DB.prepare(`UPDATE contacts SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...vals, nowIso(), contact._id).run();
    contact = await getContact(c.env, id, contact._id);
    let capi = null;
    if (b.stage) {
      // Keep the WhatsApp lead in step, then tell Meta (Conversions API) so ads learn who really buys.
      const map = { qualified: 'QUALIFIED', won: 'CONVERTED' };
      if (contact.waPhone && map[b.stage]) for (const lead of await updateLeads(c.env, id, 'phone = ?', [contact.waPhone], { status: map[b.stage] })) await publish(c.env, id, 'lead:update', { lead });
      const tenant = await getTenant(c.env, id);
      capi = await sendCapiForStage(c.env, tenant, contact, b.stage).catch((err) => ({ error: err.message }));
      contact = await getContact(c.env, id, contact._id);
    }
    await publish(c.env, id, 'contact:update', { contact });
    return c.json({ success: true, contact, capi: capi ? { sent: capi.sent || null, skipped: capi.skipped || null, error: capi.error || null } : null });
  });

  app.get(`${T}/bookings`, tenantAccess(), async (c) => {
    const from = c.req.query('from') || new Date(Date.now() - 864e5).toISOString();
    const to = c.req.query('to') || new Date(Date.now() + 14 * 864e5).toISOString();
    const { results } = await c.env.DB.prepare('SELECT * FROM leads WHERE tenant_id = ? AND booked_at >= ? AND booked_at < ? ORDER BY booked_at LIMIT 500').bind(tid(c), from, to).all();
    const conn = await getConnection(c.env, tid(c));
    return c.json({ success: true, data: results.map(rowToLead), reminders: conn?.settings?.reminders || { on: 0, hoursBefore: 2 } });
  });

  // ---------------- Instagram / Facebook content ----------------
  app.get(`${T}/ig/media`, tenantAccess(), async (c) => {
    const conn = await getConnection(c.env, tid(c));
    if (!conn?.igUserId) return c.json({ success: true, data: [], notConnected: true });
    try {
      const tok = await pageToken(c.env, conn);
      const r = await metaCall(c.env, tok, 'GET', `${conn.igUserId}/media`, { fields: 'id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,comments_count,like_count', limit: 30 });
      return c.json({ success: true, data: r.data || [] });
    } catch (err) { return metaFail(c, err); }
  });
  app.get(`${T}/fb/posts`, tenantAccess(), async (c) => {
    const conn = await getConnection(c.env, tid(c));
    if (!conn?.pageId) return c.json({ success: true, data: [], notConnected: true });
    try {
      const tok = await pageToken(c.env, conn);
      const r = await metaCall(c.env, tok, 'GET', `${conn.pageId}/posts`, { fields: 'id,message,full_picture,permalink_url,created_time', limit: 30 });
      return c.json({ success: true, data: r.data || [] });
    } catch (err) { return metaFail(c, err); }
  });

  // ---------------- Comment-to-DM rules ----------------
  const ruleOut = (r) => ({ _id: r.id, channel: r.channel, mediaId: r.media_id, mediaCaption: r.media_caption, mediaThumb: r.media_thumb, keywords: json(r.keywords, []), publicReply: r.public_reply,
    dmText: r.dm_text, followGate: !!r.follow_gate, followGateText: r.follow_gate_text, active: !!r.active, hits: r.hits, createdAt: r.created_at });
  const cleanRule = (b) => {
    const keywords = (Array.isArray(b.keywords) ? b.keywords : String(b.keywords || '').split(',')).map((k) => clip(String(k).trim(), 40)).filter(Boolean).slice(0, 20);
    const dmText = clip(String(b.dmText || '').trim(), 900);
    return { error: dmText ? null : 'Write the private DM message.', v: { channel: b.channel === 'facebook' ? 'facebook' : 'instagram', mediaId: b.mediaId ? clip(b.mediaId, 100) : null, mediaCaption: clip(b.mediaCaption, 160), mediaThumb: clip(b.mediaThumb, 1000) || null,
      keywords, publicReply: clip(b.publicReply, 500), dmText, followGate: b.followGate ? 1 : 0, followGateText: clip(b.followGateText, 500) || null, active: b.active === false ? 0 : 1 } };
  };
  app.get(`${T}/rules`, tenantAccess(), async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM comment_rules WHERE tenant_id = ? ORDER BY created_at DESC').bind(tid(c)).all();
    return c.json({ success: true, data: results.map(ruleOut) });
  });
  app.post(`${T}/rules`, tenantAccess(), async (c) => {
    const { error, v } = cleanRule(await body(c)); if (error) return fail(c, 400, error);
    const id = newId();
    await c.env.DB.prepare('INSERT INTO comment_rules (id, tenant_id, channel, media_id, media_caption, media_thumb, keywords, public_reply, dm_text, follow_gate, follow_gate_text, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, tid(c), v.channel, v.mediaId, v.mediaCaption, v.mediaThumb, JSON.stringify(v.keywords), v.publicReply, v.dmText, v.followGate, v.followGateText, v.active, nowIso()).run();
    return c.json({ success: true, rule: ruleOut(await c.env.DB.prepare('SELECT * FROM comment_rules WHERE id = ?').bind(id).first()) }, 201);
  });
  app.put(`${T}/rules/:rid`, tenantAccess(), async (c) => {
    const { error, v } = cleanRule(await body(c)); if (error) return fail(c, 400, error);
    await c.env.DB.prepare('UPDATE comment_rules SET channel = ?, media_id = ?, media_caption = ?, media_thumb = ?, keywords = ?, public_reply = ?, dm_text = ?, follow_gate = ?, follow_gate_text = ?, active = ? WHERE id = ? AND tenant_id = ?')
      .bind(v.channel, v.mediaId, v.mediaCaption, v.mediaThumb, JSON.stringify(v.keywords), v.publicReply, v.dmText, v.followGate, v.followGateText, v.active, c.req.param('rid'), tid(c)).run();
    return c.json({ success: true });
  });
  app.delete(`${T}/rules/:rid`, tenantAccess(), async (c) => {
    await c.env.DB.prepare('DELETE FROM comment_rules WHERE id = ? AND tenant_id = ?').bind(c.req.param('rid'), tid(c)).run();
    return c.json({ success: true });
  });

  // ---------------- Lead form router ----------------
  app.get(`${T}/leadforms`, tenantAccess(), async (c) => {
    const conn = await getConnection(c.env, tid(c));
    const { results: routes } = await c.env.DB.prepare('SELECT * FROM leadform_routes WHERE tenant_id = ?').bind(tid(c)).all();
    let forms = []; let warning = null;
    if (conn?.pageId) {
      try { forms = (await metaCall(c.env, await pageToken(c.env, conn), 'GET', `${conn.pageId}/leadgen_forms`, { fields: 'id,name,status,leads_count,created_time', limit: 100 })).data || []; }
      catch (err) { warning = err.message; }
    }
    const byForm = new Map(routes.map((r) => [r.form_id, r]));
    const ids = new Set([...forms.map((f) => f.id), ...routes.map((r) => r.form_id)]);
    const data = [...ids].map((fid) => {
      const f = forms.find((x) => x.id === fid) || {}; const r = byForm.get(fid);
      return { formId: fid, name: f.name || r?.form_name || fid, status: f.status || null, metaLeads: f.leads_count ?? null,
        route: r ? { templateName: r.template_name, templateLanguage: r.template_language, templateParams: json(r.template_params, []), assignTo: r.assign_to, active: !!r.active, leads: r.leads } : null };
    });
    return c.json({ success: true, data, warning, notConnected: !conn?.pageId });
  });
  app.put(`${T}/leadforms/:fid`, tenantAccess(), async (c) => {
    const b = await body(c); const fid = String(c.req.param('fid'));
    if (!/^\d+$/.test(fid)) return fail(c, 400, 'Invalid form id');
    const tpl = String(b.templateName || '').trim();
    if (tpl && !/^[a-z0-9_]{1,512}$/.test(tpl)) return fail(c, 400, 'Template names are lowercase letters, numbers and _.');
    const params = (Array.isArray(b.templateParams) ? b.templateParams : String(b.templateParams || '').split(',')).map((p) => clip(String(p).trim(), 100)).filter(Boolean).slice(0, 10);
    await c.env.DB.prepare(`INSERT INTO leadform_routes (id, tenant_id, form_id, form_name, template_name, template_language, template_params, assign_to, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, form_id) DO UPDATE SET form_name = excluded.form_name, template_name = excluded.template_name, template_language = excluded.template_language, template_params = excluded.template_params, assign_to = excluded.assign_to, active = excluded.active`)
      .bind(newId(), tid(c), fid, clip(b.formName, 200), tpl || null, clip(b.templateLanguage || 'en', 10), JSON.stringify(params), clip(b.assignTo, 80) || null, b.active === false ? 0 : 1, nowIso()).run();
    return c.json({ success: true });
  });

  // ---------------- media library (R2, public so Meta can fetch it) ----------------
  app.post(`${T}/media`, tenantAccess(), async (c) => {
    const form = await c.req.formData().catch(() => null); const file = form?.get('file');
    if (!file || typeof file === 'string') return fail(c, 400, 'Choose a photo or video.');
    const ext = MEDIA_TYPES[file.type]; if (!ext) return fail(c, 400, 'Use JPG, PNG, WEBP, MP4 or MOV.');
    const max = ext === 'mp4' || ext === 'mov' ? 95 * 1024 * 1024 : 8 * 1024 * 1024;
    if (file.size > max) return fail(c, 400, ext === 'mp4' || ext === 'mov' ? 'Videos can be at most 95 MB.' : 'Photos can be at most 8 MB.');
    const key = `social/${tid(c)}/${newId()}.${ext}`;
    await c.env.MEDIA.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
    const base = String(c.env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
    return c.json({ success: true, url: `${base}/${key}`, isVideo: ext === 'mp4' || ext === 'mov' });
  });

  app.post(`${T}/ai/write`, tenantAccess(), async (c) => {
    const b = await body(c);
    if (await limited(c.env.API_LIMIT, `aiwrite:${tid(c)}:${Math.floor(Date.now() / 60e3)}`)) return fail(c, 429, 'Too many requests.');
    try { return c.json({ success: true, result: await aiWrite(c.env, await getTenant(c.env, tid(c)), ['caption', 'ad', 'template'].includes(b.kind) ? b.kind : 'caption', clip(b.brief, 1000)) }); }
    catch (err) { return fail(c, 502, `AI could not write it: ${err.message}`); }
  });

  // ---------------- Content scheduler ----------------
  const cleanPost = (b) => {
    const media = (Array.isArray(b.media) ? b.media : []).filter((u) => /^https:\/\//.test(String(u))).slice(0, 10);
    const kind = ['image', 'reel', 'carousel', 'text'].includes(b.kind) ? b.kind : media.length > 1 ? 'carousel' : media.length ? 'image' : 'text';
    const at = new Date(b.publishAt || Date.now());
    const errors = [];
    if (Number.isNaN(at.getTime())) errors.push('Pick a valid date and time.');
    if (!b.toInstagram && !b.toFacebook) errors.push('Tick Instagram, Facebook or both.');
    if (b.toInstagram && !media.length) errors.push('Instagram posts need a photo or video.');
    if (!String(b.caption || '').trim() && !media.length) errors.push('Write a caption or add media.');
    const rule = b.rule && String(b.rule.dmText || '').trim() ? { keywords: (Array.isArray(b.rule.keywords) ? b.rule.keywords : String(b.rule.keywords || '').split(',')).map((k) => clip(k.trim(), 40)).filter(Boolean), publicReply: clip(b.rule.publicReply, 500), dmText: clip(b.rule.dmText, 900), followGate: !!b.rule.followGate, followGateText: clip(b.rule.followGateText, 500) } : null;
    return { errors, v: { kind, media, caption: clip(b.caption, 2200), toInstagram: b.toInstagram ? 1 : 0, toFacebook: b.toFacebook ? 1 : 0, publishAt: Number.isNaN(at.getTime()) ? nowIso() : at.toISOString(), status: b.draft ? 'draft' : 'scheduled', rule } };
  };
  app.get(`${T}/posts`, tenantAccess(), async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM scheduled_posts WHERE tenant_id = ? ORDER BY publish_at DESC LIMIT 200').bind(tid(c)).all();
    return c.json({ success: true, data: results.map(rowToPost) });
  });
  app.post(`${T}/posts`, tenantAccess(), async (c) => {
    const { errors, v } = cleanPost(await body(c)); if (errors.length) return fail(c, 400, errors[0], { errors });
    const id = newId(); const now = nowIso();
    await c.env.DB.prepare('INSERT INTO scheduled_posts (id, tenant_id, kind, media, caption, to_instagram, to_facebook, publish_at, status, rule, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, tid(c), v.kind, JSON.stringify(v.media), v.caption, v.toInstagram, v.toFacebook, v.publishAt, v.status, v.rule ? JSON.stringify(v.rule) : null, now, now).run();
    return c.json({ success: true, post: rowToPost(await c.env.DB.prepare('SELECT * FROM scheduled_posts WHERE id = ?').bind(id).first()) }, 201);
  });
  app.put(`${T}/posts/:pid`, tenantAccess(), async (c) => {
    const row = await c.env.DB.prepare('SELECT * FROM scheduled_posts WHERE id = ? AND tenant_id = ?').bind(c.req.param('pid'), tid(c)).first();
    if (!row) return fail(c, 404, 'Post not found');
    if (['published', 'publishing'].includes(row.status)) return fail(c, 400, 'This post is already live.');
    const { errors, v } = cleanPost(await body(c)); if (errors.length) return fail(c, 400, errors[0], { errors });
    await c.env.DB.prepare('UPDATE scheduled_posts SET kind = ?, media = ?, caption = ?, to_instagram = ?, to_facebook = ?, publish_at = ?, status = ?, rule = ?, error = NULL, updated_at = ? WHERE id = ?')
      .bind(v.kind, JSON.stringify(v.media), v.caption, v.toInstagram, v.toFacebook, v.publishAt, v.status, v.rule ? JSON.stringify(v.rule) : null, nowIso(), row.id).run();
    return c.json({ success: true });
  });
  app.delete(`${T}/posts/:pid`, tenantAccess(), async (c) => {
    await c.env.DB.prepare("DELETE FROM scheduled_posts WHERE id = ? AND tenant_id = ? AND status NOT IN ('publishing')").bind(c.req.param('pid'), tid(c)).run();
    return c.json({ success: true });
  });
  app.post(`${T}/posts/:pid/publish`, tenantAccess(), async (c) => {
    const row = await c.env.DB.prepare('SELECT * FROM scheduled_posts WHERE id = ? AND tenant_id = ?').bind(c.req.param('pid'), tid(c)).first();
    if (!row) return fail(c, 404, 'Post not found');
    if (row.status === 'published') return fail(c, 400, 'Already published.');
    try { const r = await publishPost(c.env, row); return c.json({ success: r.status !== 'failed', ...r }, r.status === 'failed' ? 502 : 200); }
    catch (err) { return fail(c, 502, err.message); }
  });

  // ---------------- Ads Hub ----------------
  app.get(`${T}/ads`, tenantAccess(), async (c) => {
    const data = c.req.query('refresh') === '1' ? await refreshInsights(c.env, tid(c)) : await listAds(c.env, tid(c));
    return c.json({ success: true, data, goals: Object.fromEntries(Object.entries(AD_GOALS).map(([k, g]) => [k, g.label])) });
  });
  app.get(`${T}/ads/account`, tenantAccess(), async (c) => {
    const conn = await getConnection(c.env, tid(c));
    if (!conn?.adAccountId) return c.json({ success: true, account: null, billingLink: BILLING_LINKS.hub });
    try { return c.json({ success: true, account: await adAccountSummary(c.env, conn), billingLink: BILLING_LINKS.ads(conn.adAccountId) }); }
    catch (err) { return metaFail(c, err); }
  });
  app.post(`${T}/ads`, tenantAccess(), async (c) => {
    const { errors, value } = cleanAdInput(await body(c)); if (errors.length) return fail(c, 400, errors[0], { errors });
    const [tenant, conn] = await Promise.all([getTenant(c.env, tid(c)), getConnection(c.env, tid(c))]);
    try { return c.json({ success: true, ad: await launchAd(c.env, tenant, conn, value) }, 201); }
    catch (err) { return fail(c, 400, `Meta did not accept the ad: ${err.message}`, { code: err.code || null }); }
  });
  app.post(`${T}/ads/:aid/status`, tenantAccess(), async (c) => {
    const b = await body(c);
    try { await setAdStatus(c.env, tid(c), c.req.param('aid'), !!b.active); return c.json({ success: true }); } catch (err) { return metaFail(c, err); }
  });
  app.post(`${T}/ads/:aid/budget`, tenantAccess(), async (c) => {
    const b = await body(c);
    try { await setAdBudget(c.env, tid(c), c.req.param('aid'), b.dailyBudget); return c.json({ success: true }); } catch (err) { return metaFail(c, err); }
  });

  // ---------------- Shared AI brain ----------------
  app.get(`${T}/knowledge`, tenantAccess(), async (c) => {
    const { results } = await c.env.DB.prepare('SELECT id, title, kind, substr(body, 1, 400) AS preview, length(body) AS size, created_at FROM knowledge WHERE tenant_id = ? ORDER BY created_at DESC').bind(tid(c)).all();
    return c.json({ success: true, data: results.map((r) => ({ _id: r.id, title: r.title, kind: r.kind, preview: r.preview, size: r.size, createdAt: r.created_at })) });
  });
  app.post(`${T}/knowledge`, tenantAccess(), async (c) => {
    const b = await body(c);
    const title = clip(String(b.title || '').trim(), 120); const text = clip(String(b.body || '').trim(), 20000);
    if (!title || !text) return fail(c, 400, 'Give it a title and some text.');
    const n = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM knowledge WHERE tenant_id = ?').bind(tid(c)).first();
    if (n.n >= 50) return fail(c, 400, 'At most 50 knowledge entries.');
    await c.env.DB.prepare('INSERT INTO knowledge (id, tenant_id, title, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId(), tid(c), title, ['faq', 'price', 'text'].includes(b.kind) ? b.kind : 'text', text, nowIso()).run();
    return c.json({ success: true }, 201);
  });
  /** Brochure / price-list PDF → text (Workers AI document conversion) → knowledge. */
  app.post(`${T}/knowledge/pdf`, tenantAccess(), async (c) => {
    const form = await c.req.formData().catch(() => null); const file = form?.get('file');
    if (!file || typeof file === 'string' || !/\.pdf$/i.test(file.name)) return fail(c, 400, 'Choose a PDF.');
    if (file.size > 15 * 1024 * 1024) return fail(c, 400, 'PDFs can be at most 15 MB.');
    try {
      const [doc] = await c.env.AI.toMarkdown([{ name: file.name, blob: new Blob([await file.arrayBuffer()], { type: 'application/pdf' }) }]);
      const text = String(doc?.data || '').replace(/\n{3,}/g, '\n\n').trim();
      if (text.length < 20) return fail(c, 400, 'Could not read text from this PDF (is it a scanned image?). Paste the important parts as text instead.');
      await c.env.DB.prepare('INSERT INTO knowledge (id, tenant_id, title, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId(), tid(c), clip(file.name.replace(/\.pdf$/i, ''), 120), 'pdf', clip(text, 20000), nowIso()).run();
      return c.json({ success: true, chars: text.length }, 201);
    } catch (err) { return fail(c, 502, `Could not read the PDF: ${err.message}`); }
  });
  app.delete(`${T}/knowledge/:kid`, tenantAccess(), async (c) => {
    await c.env.DB.prepare('DELETE FROM knowledge WHERE id = ? AND tenant_id = ?').bind(c.req.param('kid'), tid(c)).run();
    return c.json({ success: true });
  });

  // ---------------- WhatsApp: templates, health, drips ----------------
  app.get(`${T}/wa/templates`, tenantAccess(), async (c) => {
    const t = await getTenant(c.env, tid(c));
    if (!t?.wabaId) return c.json({ success: true, data: [], notConnected: true });
    try {
      const r = await metaCall(c.env, await tenantAccessToken(c.env, t), 'GET', `${t.wabaId}/message_templates`, { fields: 'name,status,language,category,rejected_reason,components', limit: 200 });
      return c.json({ success: true, data: r.data || [] });
    } catch (err) { return metaFail(c, err); }
  });
  app.post(`${T}/wa/templates`, tenantAccess(), async (c) => {
    const b = await body(c); const t = await getTenant(c.env, tid(c));
    if (!t?.wabaId) return fail(c, 400, 'Connect WhatsApp first.');
    const name = String(b.name || '').trim(); const text = String(b.body || '').trim();
    if (!/^[a-z0-9_]{1,512}$/.test(name)) return fail(c, 400, 'Template name: lowercase letters, numbers and _ only (e.g. visit_reminder_v1).');
    if (!text || text.length > 1024) return fail(c, 400, 'Write the message (up to 1024 characters).');
    const vars = [...new Set((text.match(/\{\{(\d+)\}\}/g) || []))];
    const body = { type: 'BODY', text, ...(vars.length ? { example: { body_text: [vars.map((_, i) => (b.examples?.[i] || `Sample ${i + 1}`))] } } : {}) };
    const components = [body];
    if (b.footer) components.push({ type: 'FOOTER', text: clip(b.footer, 60) });
    if (Array.isArray(b.buttons) && b.buttons.length) components.push({ type: 'BUTTONS', buttons: b.buttons.slice(0, 3).map((x) => ({ type: 'QUICK_REPLY', text: clip(x, 25) })) });
    try {
      const r = await metaCall(c.env, await tenantAccessToken(c.env, t), 'POST', `${t.wabaId}/message_templates`, { name, language: clip(b.language || 'en', 10), category: ['MARKETING', 'UTILITY'].includes(b.category) ? b.category : 'MARKETING', components });
      return c.json({ success: true, id: r.id, status: r.status });
    } catch (err) { return metaFail(c, err); }
  });
  app.get(`${T}/wa/health`, tenantAccess(), async (c) => {
    const t = await getTenant(c.env, tid(c)); const conn = await getConnection(c.env, tid(c));
    if (!t || String(t.phoneNumberId).startsWith('pending')) return c.json({ success: true, connected: false, billingLink: BILLING_LINKS.whatsapp });
    try {
      const phone = await metaCall(c.env, await tenantAccessToken(c.env, t), 'GET', t.phoneNumberId, { fields: 'display_phone_number,verified_name,quality_rating,status,messaging_limit_tier,name_status' });
      return c.json({ success: true, connected: true, phone, billingError: conn?.waBillingError || null, billingLink: BILLING_LINKS.whatsapp });
    } catch (err) { return c.json({ success: true, connected: true, error: err.message, billingError: conn?.waBillingError || null, billingLink: BILLING_LINKS.whatsapp }); }
  });

  const dripOut = (r) => ({ _id: r.id, name: r.name, segment: r.segment, steps: json(r.steps, []), active: !!r.active, sent: r.sent, createdAt: r.created_at });
  const cleanDrip = (b) => {
    const steps = (Array.isArray(b.steps) ? b.steps : []).map((s) => ({ day: Math.max(0, Math.min(60, Number(s.day) || 0)), template: String(s.template || '').trim(), language: clip(s.language || 'en', 10), params: (Array.isArray(s.params) ? s.params : String(s.params || '').split(',')).map((p) => clip(String(p).trim(), 60)).filter(Boolean).slice(0, 5) }))
      .filter((s) => /^[a-z0-9_]{1,512}$/.test(s.template)).slice(0, 6);
    return { error: !String(b.name || '').trim() ? 'Name the follow-up.' : !steps.length ? 'Add at least one step with an approved template name.' : null,
      v: { name: clip(b.name, 120), segment: ['not_booked', 'all', 'not_replied'].includes(b.segment) ? b.segment : 'not_booked', steps, active: b.active === false ? 0 : 1 } };
  };
  app.get(`${T}/drips`, tenantAccess(), async (c) => {
    const { results } = await c.env.DB.prepare('SELECT * FROM drips WHERE tenant_id = ? ORDER BY created_at DESC').bind(tid(c)).all();
    return c.json({ success: true, data: results.map(dripOut) });
  });
  app.post(`${T}/drips`, tenantAccess(), async (c) => {
    const { error, v } = cleanDrip(await body(c)); if (error) return fail(c, 400, error);
    await c.env.DB.prepare('INSERT INTO drips (id, tenant_id, name, segment, steps, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(newId(), tid(c), v.name, v.segment, JSON.stringify(v.steps), v.active, nowIso()).run();
    return c.json({ success: true }, 201);
  });
  app.put(`${T}/drips/:did`, tenantAccess(), async (c) => {
    const { error, v } = cleanDrip(await body(c)); if (error) return fail(c, 400, error);
    await c.env.DB.prepare('UPDATE drips SET name = ?, segment = ?, steps = ?, active = ? WHERE id = ? AND tenant_id = ?').bind(v.name, v.segment, JSON.stringify(v.steps), v.active, c.req.param('did'), tid(c)).run();
    return c.json({ success: true });
  });
  app.delete(`${T}/drips/:did`, tenantAccess(), async (c) => {
    await c.env.DB.prepare('DELETE FROM drips WHERE id = ? AND tenant_id = ?').bind(c.req.param('did'), tid(c)).run();
    return c.json({ success: true });
  });

  // ---------------- website sign-up (public) → admin approval ----------------
  app.post('/auth/signup', async (c) => {
    if (await limited(c.env.AUTH_LIMIT, `signup:${clientIp(c)}`)) return fail(c, 429, 'Too many attempts. Try again in a minute.');
    const b = await body(c);
    const businessName = clip(String(b.businessName || '').trim(), 120); const phone = normalizePhone(b.phone);
    const email = clip(String(b.email || '').trim().toLowerCase(), 160);
    const errors = [];
    if (!businessName) errors.push('Business name is required.');
    if (!isValidPhone(phone)) errors.push('Enter your phone number with the country code.');
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) errors.push('That email does not look right.');
    if (b.website) return c.json({ success: true }); // bots fill the hidden field
    if (errors.length) return fail(c, 400, errors[0], { errors });
    const recent = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM signups WHERE status = 'waiting' AND created_at > ?").bind(new Date(Date.now() - 3600e3).toISOString()).first();
    if (recent.n > 50) return fail(c, 429, 'Sign-ups are busy. Please try again later.');
    const langs = (Array.isArray(b.languages) ? b.languages : []).map((l) => clip(l, 20)).slice(0, 5);
    await c.env.DB.prepare('INSERT INTO signups (id, business_name, industry, city, languages, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(newId(), businessName, getTemplate(b.industry).key, clip(b.city, 80), JSON.stringify(langs), email || null, phone, nowIso()).run();
    return c.json({ success: true, message: 'Thanks! We will set up your account and send your sign-in key on WhatsApp shortly.' }, 201);
  });
  app.get('/api/signups', requireAdmin, async (c) => {
    const { results } = await c.env.DB.prepare("SELECT * FROM signups ORDER BY status = 'waiting' DESC, created_at DESC LIMIT 200").all();
    return c.json({ success: true, data: results.map((r) => ({ _id: r.id, businessName: r.business_name, industry: r.industry, city: r.city, languages: json(r.languages, []), email: r.email, phone: r.phone, status: r.status, tenantId: r.tenant_id, createdAt: r.created_at })) });
  });
  /** Creates the business (WhatsApp is connected later in its setup wizard) and returns its sign-in key once. */
  app.post('/api/signups/:sid/:action{approve|reject}', requireAdmin, async (c) => {
    const s = await c.env.DB.prepare("SELECT * FROM signups WHERE id = ? AND status = 'waiting'").bind(c.req.param('sid')).first();
    if (!s) return fail(c, 404, 'Sign-up not found or already handled.');
    if (c.req.param('action') === 'reject') { await c.env.DB.prepare("UPDATE signups SET status = 'rejected', decided_at = ? WHERE id = ?").bind(nowIso(), s.id).run(); return c.json({ success: true }); }
    const { key, hash } = await generateApiKey();
    const industry = getTemplate(s.industry).key;
    const tenant = await insertTenant(c.env, {
      businessName: s.business_name, industry, phoneNumberId: `pending-${newId()}`, wabaId: '', accessTokenEnc: await encryptToken(c.env.TOKEN_ENCRYPTION_KEY, 'pending'),
      apiKeyHash: hash, adminNotificationPhone: s.phone, tier: 0, isActive: true,
      profile: { displayName: s.business_name, address: s.city || '', faq: [], languages: json(s.languages, []) }, flow: flowFromTemplate(industry), ai: validateAi({ enabled: true }).value, templates: {},
    });
    await c.env.DB.prepare("UPDATE signups SET status = 'approved', tenant_id = ?, decided_at = ? WHERE id = ?").bind(tenant._id, nowIso(), s.id).run();
    return c.json({ success: true, tenant: publicTenant(tenant), apiKey: key });
  });
}
