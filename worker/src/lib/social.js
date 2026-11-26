// Instagram + Facebook automations: unified contacts, DM inbox, Comment-to-DM (with follow-gate), story/mention
// triggers, AI replies from the shared knowledge base, instant-form (leadgen) router and Click-to-WhatsApp sources.
import { newId } from './crypto.js';
import { json, nowIso, normalizePhone, isValidPhone } from './text.js';
import { getTenant, upsertLead, tenantAccessToken } from './db.js';
import { publish, outboundRecorder } from './chatlog.js';
import { WhatsAppClient } from './whatsapp.js';
import { metaCall, connectionByPage, connectionByIg, pageToken, getConnection } from './meta.js';
import { businessFacts } from './ai.js';

export const STAGES = ['new', 'qualified', 'booked', 'won', 'lost'];
const clip = (s, n) => String(s ?? '').slice(0, n);

// ================= unified contacts =================
const CONTACT_KEYS = { wa: 'wa_phone', ig: 'ig_id', fb: 'fb_id' };
export function rowToContact(r) {
  if (!r) return null;
  return {
    _id: r.id, tenantId: r.tenant_id, name: r.name, waPhone: r.wa_phone, igId: r.ig_id, fbId: r.fb_id, email: r.email, stage: r.stage,
    source: r.source, sourceChannel: r.source_channel, ctwaClid: r.ctwa_clid, leadgenId: r.leadgen_id, adId: r.ad_id,
    answers: json(r.answers, {}), assignedTo: r.assigned_to, value: r.value, notes: r.notes, capiSent: json(r.capi_sent, {}),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
export const getContact = async (env, tid, id) => rowToContact(await env.DB.prepare('SELECT * FROM contacts WHERE tenant_id = ? AND id = ?').bind(tid, id).first());

/**
 * Finds (or creates) the contact for one channel id and fills in what we learnt. The first source wins
 * (so "IG Reel: 2BHK Tour" stays the lead's origin even after they move to WhatsApp).
 */
export async function touchContact(env, tid, by, value, fields = {}) {
  const col = CONTACT_KEYS[by]; if (!col || !value) return null;
  const now = nowIso();
  await env.DB.prepare(`INSERT OR IGNORE INTO contacts (id, tenant_id, ${col}, name, source, source_channel, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(newId(), tid, String(value), clip(fields.name, 120), fields.source ? clip(fields.source, 200) : null, fields.sourceChannel || null, now, now).run();
  const row = await env.DB.prepare(`SELECT * FROM contacts WHERE tenant_id = ? AND ${col} = ?`).bind(tid, String(value)).first();
  const sets = []; const vals = [];
  const put = (c, v) => { sets.push(`${c} = ?`); vals.push(v); };
  if (fields.name && !row.name) put('name', clip(fields.name, 120));
  if (fields.source && !row.source) { put('source', clip(fields.source, 200)); put('source_channel', fields.sourceChannel || null); }
  for (const [k, c] of [['ctwaClid', 'ctwa_clid'], ['leadgenId', 'leadgen_id'], ['adId', 'ad_id'], ['email', 'email'], ['assignedTo', 'assigned_to'], ['campaignRef', 'campaign_ref']]) if (fields[k] && !row[c]) put(c, clip(fields[k], 300));
  if (fields.answers) put('answers', JSON.stringify({ ...json(row.answers, {}), ...fields.answers }));
  if (fields.waPhone && !row.wa_phone) {
    // The same person already has a WhatsApp contact: keep that one and copy this channel's id onto it.
    const other = await env.DB.prepare('SELECT * FROM contacts WHERE tenant_id = ? AND wa_phone = ?').bind(tid, fields.waPhone).first();
    if (other && other.id !== row.id) {
      await env.DB.prepare(`UPDATE contacts SET ${col} = NULL WHERE id = ?`).bind(row.id).run();
      await env.DB.prepare(`UPDATE contacts SET ${col} = ?, source = COALESCE(source, ?), source_channel = COALESCE(source_channel, ?), updated_at = ? WHERE id = ?`).bind(String(value), row.source, row.source_channel, now, other.id).run();
      await env.DB.prepare('UPDATE social_threads SET contact_id = ? WHERE contact_id = ?').bind(other.id, row.id).run();
      await env.DB.prepare('DELETE FROM contacts WHERE id = ?').bind(row.id).run();
      return getContact(env, tid, other.id);
    }
    put('wa_phone', fields.waPhone);
  }
  if (fields.stage && STAGES.includes(fields.stage) && STAGES.indexOf(fields.stage) > STAGES.indexOf(row.stage) && row.stage !== 'lost') put('stage', fields.stage);
  if (sets.length) { put('updated_at', now); await env.DB.prepare(`UPDATE contacts SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, row.id).run(); }
  return getContact(env, tid, row.id);
}

/** WhatsApp leads that have no CRM card yet get one (stage from what the bot already knows). */
export async function syncWhatsAppContacts(env, tid) {
  await env.DB.prepare(`INSERT OR IGNORE INTO contacts (id, tenant_id, wa_phone, name, stage, source, source_channel, created_at, updated_at)
    SELECT lower(hex(randomblob(16))), tenant_id, phone, name,
      CASE WHEN status = 'CONVERTED' THEN 'won' WHEN booked_at IS NOT NULL THEN 'booked' WHEN status = 'QUALIFIED' THEN 'qualified' ELSE 'new' END,
      CASE WHEN campaign_id IS NOT NULL THEN 'WhatsApp broadcast' ELSE 'WhatsApp' END, 'whatsapp', created_at, updated_at
    FROM leads WHERE tenant_id = ? AND status != 'COLD'`).bind(tid).run();
}

// ================= social inbox =================
export function rowToThread(r) {
  if (!r) return null;
  return { _id: r.id, channel: r.channel, userId: r.user_id, contactId: r.contact_id, name: r.name, lastMessageAt: r.last_message_at, lastPreview: r.last_preview,
    lastInboundAt: r.last_inbound_at, unread: r.unread, aiPaused: !!r.ai_paused, hot: !!r.hot, source: r.source, stage: r.stage, waPhone: r.wa_phone };
}
const THREAD_SELECT = 'SELECT t.*, c.source, c.stage, c.wa_phone FROM social_threads t LEFT JOIN contacts c ON c.id = t.contact_id';
export const getThread = async (env, tid, id) => rowToThread(await env.DB.prepare(`${THREAD_SELECT} WHERE t.tenant_id = ? AND t.id = ?`).bind(tid, id).first());

async function threadFor(env, tid, channel, userId, name = '') {
  const now = nowIso();
  await env.DB.prepare('INSERT OR IGNORE INTO social_threads (id, tenant_id, channel, user_id, name, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(newId(), tid, channel, String(userId), clip(name, 120), now).run();
  const r = await env.DB.prepare(`${THREAD_SELECT} WHERE t.tenant_id = ? AND t.channel = ? AND t.user_id = ?`).bind(tid, channel, String(userId)).first();
  if (!r.contact_id) {
    const contact = await touchContact(env, tid, channel === 'instagram' ? 'ig' : 'fb', userId, { name, source: channel === 'instagram' ? 'Instagram DM' : 'Messenger', sourceChannel: channel });
    await env.DB.prepare('UPDATE social_threads SET contact_id = ? WHERE id = ?').bind(contact._id, r.id).run();
    r.contact_id = contact._id;
  }
  if (name && !r.name) await env.DB.prepare('UPDATE social_threads SET name = ? WHERE id = ?').bind(clip(name, 120), r.id).run();
  return rowToThread({ ...r, name: r.name || name });
}

export async function addSocialMessage(env, tid, thread, { direction, sentBy, text, meta = null, mid = null }) {
  const now = nowIso(); const id = newId();
  const ins = await env.DB.prepare('INSERT OR IGNORE INTO social_messages (id, tenant_id, thread_id, direction, sent_by, text, meta, mid, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, tid, thread._id, direction, sentBy, clip(text, 4000), meta ? JSON.stringify(meta) : null, mid, now).run();
  if (!ins.meta?.changes) return null; // already stored (Meta retried)
  await env.DB.prepare(`UPDATE social_threads SET last_message_at = ?, last_preview = ?, ${direction === 'in' ? 'last_inbound_at = ?, unread = unread + 1' : 'last_inbound_at = COALESCE(last_inbound_at, ?)'} WHERE id = ?`)
    .bind(now, clip(text, 120), now, thread._id).run();
  const msg = { _id: id, threadId: thread._id, direction, sentBy, text, meta, createdAt: now };
  await publish(env, tid, 'social:message', { message: msg, thread: await getThread(env, tid, thread._id) });
  return msg;
}

export async function listThreads(env, tid, { channel = '', unread = false, hot = false, search = '', limit = 50 } = {}) {
  const where = ['t.tenant_id = ?']; const vals = [tid];
  if (channel) { where.push('t.channel = ?'); vals.push(channel); }
  if (unread) where.push('t.unread > 0');
  if (hot) where.push("(t.hot = 1 OR c.stage IN ('qualified','booked'))");
  if (search) { where.push('t.name LIKE ?'); vals.push(`%${search}%`); }
  const { results } = await env.DB.prepare(`${THREAD_SELECT} WHERE ${where.join(' AND ')} ORDER BY t.last_message_at DESC LIMIT ?`).bind(...vals, limit).all();
  return results.map(rowToThread);
}
export async function threadMessages(env, tid, threadId, limit = 100) {
  const { results } = await env.DB.prepare('SELECT * FROM social_messages WHERE tenant_id = ? AND thread_id = ? ORDER BY created_at DESC LIMIT ?').bind(tid, threadId, limit).all();
  return results.reverse().map((m) => ({ _id: m.id, direction: m.direction, sentBy: m.sent_by, text: m.text, meta: json(m.meta, null), createdAt: m.created_at }));
}

// ================= sending (Instagram DM / Messenger) =================
/** Messenger Platform send (works for both a Page's Messenger and its linked Instagram account). */
export async function sendDm(env, conn, recipient, message) {
  const token = await pageToken(env, conn);
  return metaCall(env, token, 'POST', `${conn.pageId}/messages`, { recipient, message, ...(recipient.comment_id ? {} : { messaging_type: 'RESPONSE' }) });
}
export async function replyInThread(env, tid, conn, thread, text, sentBy = 'agent') {
  const out = await sendDm(env, conn, { id: thread.userId }, { text: clip(text, 1000) });
  return addSocialMessage(env, tid, thread, { direction: 'out', sentBy, text, mid: out?.message_id || null });
}

// ================= shared AI brain =================
export async function knowledgeText(env, tid, max = 6000) {
  const { results } = await env.DB.prepare('SELECT title, kind, body FROM knowledge WHERE tenant_id = ? ORDER BY created_at').bind(tid).all();
  let out = '';
  for (const k of results) { const add = `\n[${k.title}]\n${k.body}\n`; if (out.length + add.length > max) { out += add.slice(0, Math.max(0, max - out.length)); break; } out += add; }
  return out.trim();
}

const PHONE_RE = /(?:\+?\d[\d\s-]{8,16}\d)/;
/** A phone number typed in a DM (Indian numbers without +91 are fine). */
export function phoneInText(text) {
  const m = String(text || '').match(PHONE_RE); if (!m) return null;
  const p = normalizePhone(m[0]);
  return isValidPhone(p) ? p : null;
}

async function aiAllowed(env, tid, cap = 400) {
  const day = nowIso().slice(0, 10);
  const r = await env.DB.prepare('INSERT INTO ai_usage (tenant_id, day, replies) VALUES (?, ?, 1) ON CONFLICT (tenant_id, day) DO UPDATE SET replies = replies + 1 RETURNING replies').bind(`${tid}:social`, day).first();
  return (r?.replies || 0) <= cap;
}

/** Short DM reply from the business's own facts; steers towards their WhatsApp number. */
export async function aiSocialReply(env, tenant, thread, history) {
  if (!env.AI) return null;
  const kb = await knowledgeText(env, tenant._id);
  const channel = thread.channel === 'instagram' ? 'Instagram DM' : 'Facebook Messenger';
  const sys = [
    `You are the friendly assistant of this business, replying in ${channel}. Reply in the customer's language (English, Telugu, Hindi… as they write). Keep it under 60 words, no markdown.`,
    'Only use the facts below. If you do not know, say a team member will reply soon.',
    thread.waPhone ? 'You already have their WhatsApp number; tell them the team will follow up on WhatsApp.' : 'Politely ask for their WhatsApp number (with country code) so the team can send details and book a visit/appointment. Ask at most once every few messages.',
    '', 'BUSINESS FACTS:', businessFacts(tenant), kb ? `\nKNOWLEDGE BASE:\n${kb}` : '',
  ].join('\n');
  const messages = [{ role: 'system', content: sys }, ...history.slice(-10).map((m) => ({ role: m.direction === 'in' ? 'user' : 'assistant', content: clip(m.text, 800) }))];
  try {
    const r = await env.AI.run(env.AI_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages, max_tokens: 220, temperature: 0.4 });
    const text = String(r?.response || '').trim();
    return text ? clip(text, 900) : null;
  } catch (err) { console.warn('[Social AI] failed:', err.message); return null; }
}

/** Turns a phone number from a DM into a WhatsApp lead linked to the same contact. */
async function capturePhone(env, tenant, thread, phone) {
  const contact = await touchContact(env, tenant._id, thread.channel === 'instagram' ? 'ig' : 'fb', thread.userId, { waPhone: phone, stage: 'qualified' });
  await env.DB.prepare('UPDATE social_threads SET hot = 1 WHERE id = ?').bind(thread._id).run();
  const lead = await upsertLead(env, tenant._id, phone, { onInsert: { status: 'QUALIFIED', name: thread.name || '' }, mergeData: { source: contact?.source || thread.channel } });
  await publish(env, tenant._id, 'lead:update', { lead });
  return contact;
}

// ================= webhook ingest =================
/** Splits an Instagram / Page webhook into stored events (never lost: processed now, retried by the cron). */
export async function ingestSocialWebhook(env, body) {
  const events = [];
  const object = body?.object;
  for (const entry of body?.entry || []) {
    const conn = object === 'instagram' ? await connectionByIg(env, entry.id) : await connectionByPage(env, entry.id);
    if (!conn) { console.warn(`[Social] no business for ${object} ${entry.id}`); continue; }
    const tid = conn.tenantId;
    for (const m of entry.messaging || []) {
      const mid = m.message?.mid || (m.postback ? `pb:${m.sender?.id}:${m.timestamp}` : null);
      if (m.message?.is_echo || (!m.message && !m.postback)) continue;
      events.push({ tid, kind: object === 'instagram' ? 'ig_message' : 'fb_message', dedupe: mid ? `${tid}:${mid}` : null, payload: m });
    }
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      if (object === 'instagram' && ch.field === 'comments' && v.id) events.push({ tid, kind: 'ig_comment', dedupe: `${tid}:igc:${v.id}`, payload: v });
      else if (object === 'instagram' && ch.field === 'mentions') events.push({ tid, kind: 'ig_mention', dedupe: `${tid}:igm:${v.comment_id || v.media_id}`, payload: v });
      else if (ch.field === 'feed' && v.item === 'comment' && v.verb === 'add' && v.comment_id) events.push({ tid, kind: 'fb_comment', dedupe: `${tid}:fbc:${v.comment_id}`, payload: v });
      else if (ch.field === 'leadgen' && v.leadgen_id) events.push({ tid, kind: 'leadgen', dedupe: `${tid}:lg:${v.leadgen_id}`, payload: v });
    }
  }
  const ids = [];
  for (const e of events) {
    const id = newId();
    const r = await env.DB.prepare('INSERT OR IGNORE INTO social_events (id, tenant_id, kind, dedupe, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, e.tid, e.kind, e.dedupe, JSON.stringify(e.payload), nowIso()).run();
    if (r.meta?.changes) ids.push(id);
  }
  return ids;
}

/** Processes stored events (new ones right away; the cron retries any that failed, up to 5 times). */
export async function processSocialEvents(env, ids = null) {
  const rows = ids
    ? (ids.length ? (await env.DB.prepare(`SELECT * FROM social_events WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all()).results : [])
    : (await env.DB.prepare("SELECT * FROM social_events WHERE status IN ('pending','failed') AND tries < 5 AND created_at < ? ORDER BY created_at LIMIT 50").bind(new Date(Date.now() - 60e3).toISOString()).all()).results;
  for (const ev of rows) {
    try {
      const out = await handleEvent(env, ev.tenant_id, ev.kind, json(ev.payload, {}));
      await env.DB.prepare('UPDATE social_events SET status = ?, tries = tries + 1, error = NULL WHERE id = ?').bind(out === 'skip' ? 'skipped' : 'done', ev.id).run();
    } catch (err) {
      console.error(`[Social] ${ev.kind} failed:`, err.message);
      await env.DB.prepare("UPDATE social_events SET status = 'failed', tries = tries + 1, error = ? WHERE id = ?").bind(clip(err.message, 500), ev.id).run();
    }
  }
  // Keep 30 days of processed events.
  if (!ids) await env.DB.prepare("DELETE FROM social_events WHERE status IN ('done','skipped') AND created_at < ?").bind(new Date(Date.now() - 30 * 864e5).toISOString()).run();
}

async function handleEvent(env, tid, kind, p) {
  const [tenant, conn] = await Promise.all([getTenant(env, tid), getConnection(env, tid)]);
  if (!tenant || !conn) return 'skip';
  if (kind === 'ig_message' || kind === 'fb_message') return onDm(env, tenant, conn, kind === 'ig_message' ? 'instagram' : 'facebook', p);
  if (kind === 'ig_comment' || kind === 'fb_comment') return onComment(env, tenant, conn, kind === 'ig_comment' ? 'instagram' : 'facebook', p);
  if (kind === 'ig_mention') return onMention(env, tenant, conn, p);
  if (kind === 'leadgen') return onLeadgen(env, tenant, conn, p);
  return 'skip';
}

// ---------- DMs ----------
async function onDm(env, tenant, conn, channel, m) {
  const senderId = m.sender?.id; if (!senderId) return 'skip';
  if (senderId === conn.pageId || senderId === conn.igUserId) return 'skip';
  const s = conn.settings || {};
  let name = '';
  try { const tok = await pageToken(env, conn); const prof = await metaCall(env, tok, 'GET', senderId, { fields: channel === 'instagram' ? 'name,username' : 'name' }); name = prof.name || prof.username || ''; } catch { /* profile is optional */ }
  const thread = await threadFor(env, tenant._id, channel, senderId, name);
  const story = m.message?.reply_to?.story;
  const storyMention = (m.message?.attachments || []).some((a) => a.type === 'story_mention');
  const payload = m.message?.quick_reply?.payload || m.postback?.payload || '';
  const text = m.message?.text || m.postback?.title || (storyMention ? '📣 Mentioned you in their story' : (m.message?.attachments?.length ? `📎 ${m.message.attachments[0].type}` : ''));
  const saved = await addSocialMessage(env, tenant._id, thread, { direction: 'in', sentBy: 'customer', text, mid: m.message?.mid || null, meta: story ? { storyReply: story.url || story.id } : storyMention ? { storyMention: true } : payload ? { payload } : null });
  if (!saved) return 'skip';

  // Follow-gate: "Send me the details" tapped → check they follow, then send the details.
  if (payload.startsWith('GATE:')) {
    const rule = await env.DB.prepare('SELECT * FROM comment_rules WHERE id = ? AND tenant_id = ?').bind(payload.slice(5), tenant._id).first();
    if (rule) {
      const follows = await followsBusiness(env, conn, senderId);
      if (follows === false) {
        await sendDm(env, conn, { id: senderId }, { text: clip(rule.follow_gate_text || 'Please follow our account first, then tap the button again 🙏', 900), quick_replies: [{ content_type: 'text', title: '✅ I followed', payload: `GATE:${rule.id}` }] });
        await addSocialMessage(env, tenant._id, thread, { direction: 'out', sentBy: 'automation', text: rule.follow_gate_text || 'Please follow our account first' });
      } else await replyInThread(env, tenant._id, conn, thread, rule.dm_text, 'automation');
      return 'ok';
    }
  }
  // Icebreaker taps carry the question as their payload — answered by the AI like a typed question.
  const phone = phoneInText(text);
  if (phone && !thread.waPhone) { await capturePhone(env, tenant, thread, phone); thread.waPhone = phone; }
  if (story && s.storyReplies && s.storyReplyText) { await replyInThread(env, tenant._id, conn, thread, s.storyReplyText, 'automation'); return 'ok'; }
  if (storyMention && s.mentions && s.mentionText) { await replyInThread(env, tenant._id, conn, thread, s.mentionText, 'automation'); return 'ok'; }

  const aiOn = channel === 'instagram' ? s.igAi !== false : s.messengerAi !== false;
  if (!aiOn || thread.aiPaused) return 'ok';
  if (!(await aiAllowed(env, tenant._id))) return 'ok';
  const history = await threadMessages(env, tenant._id, thread._id, 12);
  let reply = await aiSocialReply(env, tenant, thread, history);
  if (phone && !reply) reply = 'Thank you! Our team will message you on WhatsApp shortly. 🙏';
  if (reply) await replyInThread(env, tenant._id, conn, thread, reply, 'ai');
  return 'ok';
}

/** true / false, or null when Instagram does not tell us (the details are sent anyway). */
export async function followsBusiness(env, conn, igsid) {
  try { const tok = await pageToken(env, conn); const r = await metaCall(env, tok, 'GET', igsid, { fields: 'is_user_follow_business' }); return typeof r.is_user_follow_business === 'boolean' ? r.is_user_follow_business : null; }
  catch { return null; }
}

// ---------- comments ----------
export function ruleMatches(rule, text, mediaId) {
  if (!rule.active) return false;
  if (rule.media_id && rule.media_id !== mediaId) return false;
  const kws = json(rule.keywords, []).map((k) => String(k).trim().toLowerCase()).filter(Boolean);
  if (!kws.length) return true;
  const t = String(text || '').toLowerCase();
  return kws.some((k) => new RegExp(`(^|[^\\p{L}\\p{N}])${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(t));
}

async function onComment(env, tenant, conn, channel, v) {
  const commentId = channel === 'instagram' ? v.id : v.comment_id;
  const fromId = v.from?.id; const text = channel === 'instagram' ? v.text : v.message;
  const mediaId = channel === 'instagram' ? v.media?.id : v.post_id;
  if (!fromId || fromId === conn.igUserId || fromId === conn.pageId) return 'skip'; // our own replies
  if (v.parent_id && channel === 'facebook' && v.parent_id !== v.post_id) return 'skip'; // replies inside a thread
  const { results } = await env.DB.prepare('SELECT * FROM comment_rules WHERE tenant_id = ? AND channel = ? AND active = 1 ORDER BY media_id IS NULL, created_at').bind(tenant._id, channel).all();
  const rule = results.find((r) => ruleMatches(r, text, mediaId));
  if (!rule) return 'skip';
  const tok = await pageToken(env, conn);
  const name = v.from?.username || v.from?.name || '';
  const source = `${channel === 'instagram' ? 'IG' : 'FB'} ${channel === 'instagram' && v.media?.media_product_type === 'REELS' ? 'Reel' : 'Post'}: ${clip(rule.media_caption || 'comment', 60)}`;
  await touchContact(env, tenant._id, channel === 'instagram' ? 'ig' : 'fb', fromId, { name, source, sourceChannel: channel, answers: { firstComment: clip(text, 200) } });
  // 1) public reply under the comment  2) private DM (or the follow-gate question)
  if (rule.public_reply) {
    await metaCall(env, tok, 'POST', channel === 'instagram' ? `${commentId}/replies` : `${commentId}/comments`, { message: clip(rule.public_reply, 500) }).catch((e) => console.warn('[Social] public reply failed:', e.message));
  }
  const message = rule.follow_gate && channel === 'instagram'
    ? { text: clip(rule.follow_gate_text || 'Thanks for your comment! Tap below and I will send you the details 👇', 900), quick_replies: [{ content_type: 'text', title: 'Send me the details', payload: `GATE:${rule.id}` }] }
    : { text: clip(rule.dm_text, 900) };
  const out = await sendDm(env, conn, { comment_id: commentId }, message);
  const thread = await threadFor(env, tenant._id, channel, fromId, name);
  await addSocialMessage(env, tenant._id, thread, { direction: 'in', sentBy: 'customer', text: `💬 Commented: ${clip(text, 300)}`, meta: { commentId, mediaId } });
  await addSocialMessage(env, tenant._id, thread, { direction: 'out', sentBy: 'automation', text: message.text, mid: out?.message_id || null });
  await env.DB.prepare('UPDATE comment_rules SET hits = hits + 1 WHERE id = ?').bind(rule.id).run();
  return 'ok';
}

async function onMention(env, tenant, conn, v) {
  const s = conn.settings || {};
  if (!s.mentions || !s.mentionText || !v.comment_id) return 'skip';
  // A tag in a comment: the comment can be answered with a private reply.
  await sendDm(env, conn, { comment_id: v.comment_id }, { text: clip(s.mentionText, 900) }).catch((e) => console.warn('[Social] mention reply failed:', e.message));
  return 'ok';
}

// ---------- instant forms (leadgen) ----------
const FIELD_ALIASES = { name: ['full_name', 'name', 'first_name'], phone: ['phone_number', 'phone', 'mobile', 'whatsapp_number', 'contact_number'], email: ['email', 'email_address'] };
export function parseLeadFields(fieldData = []) {
  const all = {}; for (const f of fieldData) all[f.name] = (f.values || []).join(', ');
  const pick = (keys) => keys.map((k) => all[k]).find(Boolean) || '';
  const first = all.first_name && all.last_name ? `${all.first_name} ${all.last_name}` : '';
  return { name: first || pick(FIELD_ALIASES.name), phone: pick(FIELD_ALIASES.phone), email: pick(FIELD_ALIASES.email), answers: all };
}
export const fillParams = (params, vars) => params.map((p) => String(p).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '')).map((s) => s || '-');

async function onLeadgen(env, tenant, conn, v) {
  const tok = await pageToken(env, conn);
  const lead = await metaCall(env, tok, 'GET', v.leadgen_id, { fields: 'field_data,form_id,ad_id,ad_name,campaign_name,created_time' });
  const f = parseLeadFields(lead.field_data);
  const route = await env.DB.prepare('SELECT * FROM leadform_routes WHERE tenant_id = ? AND form_id = ? AND active = 1').bind(tenant._id, String(v.form_id || lead.form_id)).first();
  const phone = normalizePhone(f.phone);
  const source = `FB Lead Ad: ${route?.form_name || lead.campaign_name || lead.ad_name || 'Instant form'}`;
  if (!isValidPhone(phone)) { console.warn('[Leadgen] lead without a valid phone', v.leadgen_id); return 'skip'; }
  await touchContact(env, tenant._id, 'wa', phone, { name: f.name, email: f.email, source, sourceChannel: 'leadgen', leadgenId: v.leadgen_id, adId: v.ad_id || lead.ad_id, answers: f.answers, assignedTo: route?.assign_to || null });
  const waLead = await upsertLead(env, tenant._id, phone, { onInsert: { status: 'NEW', name: f.name }, mergeData: { ...f.answers, source } });
  await publish(env, tenant._id, 'lead:update', { lead: waLead });
  if (route) await env.DB.prepare('UPDATE leadform_routes SET leads = leads + 1 WHERE id = ?').bind(route.id).run();
  // Instant WhatsApp welcome (template: a new lead has not opened the 24-hour window yet).
  if (route?.template_name) {
    const wa = new WhatsAppClient(env, { accessToken: await tenantAccessToken(env, tenant), phoneNumberId: tenant.phoneNumberId }, { onSent: outboundRecorder(env, tenant._id, 'broadcast') });
    const params = fillParams(json(route.template_params, []), { name: f.name || 'there', business: tenant.profile?.displayName || tenant.businessName, form: route.form_name });
    await wa.template(phone, route.template_name, params, route.template_language || 'en');
  }
  await env.HUB.get(env.HUB.idFromName(tenant._id)).notify(tenant._id, 'lead', { title: '🔥 New lead form', body: `${f.name || phone} — ${source}${route?.assign_to ? ` → ${route.assign_to}` : ''}`.slice(0, 180), url: '/#/crm', tag: `lg-${v.leadgen_id}` }).catch(() => {});
  return 'ok';
}

// ---------- Click-to-WhatsApp referrals (from the WhatsApp webhook) ----------
/** A customer who tapped a Click-to-WhatsApp ad: remember the ad and ctwa_clid for the Conversions API. */
export async function recordCtwaReferral(env, tenantId, from, name, referral) {
  if (!referral) return;
  const label = referral.headline || referral.body || referral.source_id || 'ad';
  await touchContact(env, tenantId, 'wa', from, { name, source: `Click-to-WhatsApp: ${clip(label, 80)}`, sourceChannel: 'ctwa', ctwaClid: referral.ctwa_clid, adId: referral.source_type === 'ad' ? referral.source_id : null });
}
