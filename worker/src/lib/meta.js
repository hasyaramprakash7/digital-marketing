// Meta Graph API for Facebook Pages, Instagram, Marketing API and Conversions API, plus each business's Meta connection.
import { encryptToken, decryptToken } from './crypto.js';
import { json, nowIso } from './text.js';

export const graphVersion = (env) => env.GRAPH_API_VERSION || 'v25.0';
const graphBase = (env) => `${String(env.GRAPH_BASE_URL || 'https://graph.facebook.com').replace(/\/$/, '')}/${graphVersion(env)}`;
/** Staging has no Meta account: every call succeeds with a made-up id, so whole flows can be tried. */
const isFake = (env) => env.GRAPH_BASE_URL === 'fake';

export class MetaError extends Error {
  constructor(message, { status, code, subcode, data } = {}) { super(message); this.status = status; this.code = code; this.subcode = subcode; this.data = data; }
}

/** One Graph call. `params` go in the query string for GET/DELETE and in a JSON body otherwise. */
export async function metaCall(env, token, method, path, params = {}) {
  if (isFake(env)) return { id: `fake_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, data: [], success: true };
  const url = new URL(`${graphBase(env)}/${String(path).replace(/^\//, '')}`);
  const init = { method, headers: { Authorization: `Bearer ${token}` } };
  if (method === 'GET' || method === 'DELETE') {
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  } else {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(params);
  }
  let res;
  try { res = await fetch(url, init); } catch (err) { throw new MetaError(`Could not reach Meta: ${err.message}`, { status: 0 }); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data?.error) {
    const e = data?.error || {};
    throw new MetaError(e.error_user_msg || e.message || `Meta returned HTTP ${res.status}`, { status: res.status, code: e.code, subcode: e.error_subcode, data: e });
  }
  return data;
}

/** OAuth code (from Facebook Login for Business / Embedded Signup) → access token. */
export async function exchangeCode(env, code, redirectUri) {
  if (isFake(env)) return { access_token: 'fake-token', expires_in: 5184000 };
  const url = new URL(`${graphBase(env)}/oauth/access_token`);
  url.searchParams.set('client_id', env.META_APP_ID || '');
  url.searchParams.set('client_secret', env.META_APP_SECRET || '');
  url.searchParams.set('code', code);
  if (redirectUri) url.searchParams.set('redirect_uri', redirectUri);
  const data = await fetch(url).then((r) => r.json()).catch(() => ({}));
  if (!data.access_token) throw new MetaError(data?.error?.message || 'Meta did not return an access token.');
  return data;
}

/** Short-lived user token → long-lived (≈60 days). System-user tokens from Embedded Signup are returned unchanged. */
export async function longLived(env, token) {
  if (isFake(env) || !env.META_APP_ID || !env.META_APP_SECRET) return { access_token: token };
  const url = new URL(`${graphBase(env)}/oauth/access_token`);
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', env.META_APP_ID);
  url.searchParams.set('client_secret', env.META_APP_SECRET);
  url.searchParams.set('fb_exchange_token', token);
  const data = await fetch(url).then((r) => r.json()).catch(() => ({}));
  return data.access_token ? data : { access_token: token };
}

/** Pages (with their Instagram account) and ad accounts the token can manage. */
export async function discoverAssets(env, token) {
  const [pages, ads] = await Promise.all([
    metaCall(env, token, 'GET', 'me/accounts', { fields: 'id,name,access_token,instagram_business_account{id,username,profile_picture_url}', limit: 100 }).catch((e) => ({ data: [], error: e.message })),
    metaCall(env, token, 'GET', 'me/adaccounts', { fields: 'id,name,account_status,currency', limit: 100 }).catch((e) => ({ data: [], error: e.message })),
  ]);
  return {
    pages: (pages.data || []).map((p) => ({ id: p.id, name: p.name, hasToken: !!p.access_token, ig: p.instagram_business_account ? { id: p.instagram_business_account.id, username: p.instagram_business_account.username, picture: p.instagram_business_account.profile_picture_url } : null })),
    adAccounts: (ads.data || []).map((a) => ({ id: a.id, name: a.name, status: a.account_status, currency: a.currency })),
    _pages: pages.data || [],
    errors: [pages.error, ads.error].filter(Boolean),
  };
}

// ---------------- connection storage ----------------
export function rowToConnection(r) {
  if (!r) return null;
  return {
    tenantId: r.tenant_id, pageId: r.page_id, pageName: r.page_name, igUserId: r.ig_user_id, igUsername: r.ig_username,
    adAccountId: r.ad_account_id, adAccountName: r.ad_account_name, adCurrency: r.ad_currency, datasetId: r.dataset_id,
    adAccountStatus: r.ad_account_status, waBillingError: r.wa_billing_error, billingCheckedAt: r.billing_checked_at,
    webhooksOk: !!r.webhooks_ok, settings: json(r.settings, {}), tokenExpiresAt: r.token_expires_at,
    connectedAt: r.connected_at, updatedAt: r.updated_at,
    _userTokenEnc: r.user_token_enc, _pageTokenEnc: r.page_token_enc,
  };
}
export const publicConnection = (c) => { if (!c) return null; const { _userTokenEnc, _pageTokenEnc, ...rest } = c; return { ...rest, connected: !!(c.pageId || c.adAccountId || c._userTokenEnc) }; };

export const getConnection = async (env, tenantId) => rowToConnection(await env.DB.prepare('SELECT * FROM meta_connections WHERE tenant_id = ?').bind(tenantId).first());
export const connectionByPage = async (env, pageId) => rowToConnection(await env.DB.prepare('SELECT * FROM meta_connections WHERE page_id = ? LIMIT 1').bind(String(pageId)).first());
export const connectionByIg = async (env, igId) => rowToConnection(await env.DB.prepare('SELECT * FROM meta_connections WHERE ig_user_id = ? LIMIT 1').bind(String(igId)).first());

export const pageToken = (env, conn) => (conn?._pageTokenEnc ? decryptToken(env.TOKEN_ENCRYPTION_KEY, conn._pageTokenEnc) : Promise.reject(new MetaError('Connect a Facebook Page first.')));
export const userToken = (env, conn) => (conn?._userTokenEnc ? decryptToken(env.TOKEN_ENCRYPTION_KEY, conn._userTokenEnc) : Promise.reject(new MetaError('Connect your Meta account first.')));

const CONN_COLS = {
  pageId: 'page_id', pageName: 'page_name', igUserId: 'ig_user_id', igUsername: 'ig_username', adAccountId: 'ad_account_id', adAccountName: 'ad_account_name',
  adCurrency: 'ad_currency', datasetId: 'dataset_id', adAccountStatus: 'ad_account_status', waBillingError: 'wa_billing_error', billingCheckedAt: 'billing_checked_at',
  webhooksOk: 'webhooks_ok', settings: 'settings', tokenExpiresAt: 'token_expires_at',
};
/** Insert or update; `userToken` / `pageToken` are encrypted before storage. */
export async function saveConnection(env, tenantId, fields) {
  const now = nowIso();
  const cols = {}; const key = env.TOKEN_ENCRYPTION_KEY;
  for (const [k, v] of Object.entries(fields)) if (CONN_COLS[k]) cols[CONN_COLS[k]] = k === 'settings' ? JSON.stringify(v || {}) : k === 'webhooksOk' ? (v ? 1 : 0) : v ?? null;
  if (fields.userToken) cols.user_token_enc = await encryptToken(key, fields.userToken);
  if (fields.pageToken) cols.page_token_enc = await encryptToken(key, fields.pageToken);
  if (fields.pageToken === null) cols.page_token_enc = null;
  const existing = await env.DB.prepare('SELECT tenant_id FROM meta_connections WHERE tenant_id = ?').bind(tenantId).first();
  if (!existing) {
    const names = ['tenant_id', 'connected_at', 'updated_at', ...Object.keys(cols)];
    await env.DB.prepare(`INSERT INTO meta_connections (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`).bind(tenantId, now, now, ...Object.values(cols)).run();
  } else if (Object.keys(cols).length) {
    await env.DB.prepare(`UPDATE meta_connections SET ${Object.keys(cols).map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE tenant_id = ?`).bind(...Object.values(cols), now, tenantId).run();
  }
  return getConnection(env, tenantId);
}

export async function disconnect(env, tenantId) {
  await env.DB.prepare('DELETE FROM meta_connections WHERE tenant_id = ?').bind(tenantId).run();
}

// Webhook fields this app listens to on a Page (Instagram comes through the same Page subscription).
export const PAGE_FIELDS = ['messages', 'messaging_postbacks', 'message_reactions', 'feed', 'leadgen', 'mention'];

/** Subscribes the Page (and with it the linked Instagram account) to this app's webhooks. */
export async function subscribePage(env, pageId, token) {
  return metaCall(env, token, 'POST', `${pageId}/subscribed_apps`, { subscribed_fields: PAGE_FIELDS.join(',') });
}

/** Ad account status codes → plain words. */
export const AD_STATUS = { 1: 'Active', 2: 'Disabled', 3: 'Unsettled (payment due)', 7: 'Pending risk review', 8: 'Pending settlement', 9: 'In grace period', 100: 'Pending closure', 101: 'Closed', 201: 'Any active', 202: 'Any closed' };
export const AD_STATUS_BAD = new Set([2, 3, 8, 9, 100, 101]);

/** Billing hub links (the business adds UPI / card on Meta — we never touch money). */
export const BILLING_LINKS = {
  hub: 'https://business.facebook.com/latest/billing_hub/payment_methods',
  ads: (adAccountId) => `https://business.facebook.com/billing_hub/accounts/details?asset_id=${String(adAccountId || '').replace(/^act_/, '')}`,
  whatsapp: 'https://business.facebook.com/billing_hub/payment_methods',
};
