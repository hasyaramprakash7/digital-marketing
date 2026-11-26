/* Bluxury Growth Suite — Omni-Inbox, WhatsApp, Instagram, Facebook, Content scheduler, Ads Hub, CRM & Bookings, Setup.
   Loaded before app.js; app.js calls window.OmniModule(BX) with its helpers and merges these pages. */
window.OmniModule = function OmniModule(BX) {
  'use strict';
  const { $, $$, esc, icon, api, toast, modal, state, hydrateIcons, uploadFile, avatar, relTime, shortWhen, debounce, isAdmin, log } = BX;
  const T = () => `/omni/${state.tenantId}`;
  const page = () => $('#page');
  const omni = { summary: null, inbox: { filter: 'all', search: '', active: null, items: [] }, crm: { view: 'board' }, ig: { tab: 'comments' }, fb: { tab: 'forms' }, wa: { tab: 'templates' }, content: { month: null } };
  const CH = {
    whatsapp: { label: 'WhatsApp', color: '#25D366', short: 'WA' },
    instagram: { label: 'Instagram', color: '#E1306C', short: 'IG' },
    facebook: { label: 'Facebook', color: '#1877F2', short: 'FB' },
  };
  const chBadge = (ch) => `<span class="ch-badge" style="background:${CH[ch]?.color || '#64748b'}" title="${esc(CH[ch]?.label || ch)}">${esc(CH[ch]?.short || '?')}</span>`;
  const STAGES = [['new', 'New Lead', 'blue'], ['qualified', 'AI Qualified', 'indigo'], ['booked', 'Call / Visit Booked', 'amber'], ['won', 'Won', 'green'], ['lost', 'Lost', 'red']];
  const stageLabel = (s) => STAGES.find((x) => x[0] === s)?.[1] || s;
  const errText = (err) => err?.data?.errors?.join(' · ') || err?.message || 'Something went wrong';
  const busy = async (btn, fn) => { if (btn) btn.disabled = true; try { return await fn(); } finally { if (btn) btn.disabled = false; } };
  const head = (title, sub, actions = '') => `<div class="page-head"><div><h1>${esc(title)}</h1><p>${sub}</p></div><span class="spacer"></span>${actions}</div>`;
  const notConnected = (what = 'Facebook Page and Instagram') => `<div class="banner amber">${icon('alert')}<div><strong>Connect Meta first.</strong> Link your ${esc(what)} in <a href="#/setup">Setup</a> to use this.</div></div>`;
  const tabsHtml = (id, tabs, active) => `<div class="tabs omni-tabs" id="${id}">${tabs.map(([k, l]) => `<button type="button" data-k="${k}" class="${k === active ? 'active' : ''}">${esc(l)}</button>`).join('')}</div>`;
  const bindTabs = (id, cb) => $$(`#${id} button`).forEach((b) => b.addEventListener('click', () => cb(b.dataset.k)));
  const fmtMoney = (n, cur = 'INR') => { try { return new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur || 'INR', maximumFractionDigits: 0 }).format(Number(n) || 0); } catch { return `${cur} ${Math.round(n || 0)}`; } };
  const localInput = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };

  async function loadSummary(force = false) {
    if (!state.tenantId) return null;
    if (omni.summary && !force && omni.summary._t === state.tenantId && Date.now() - omni.summary._at < 30000) return omni.summary;
    try { const s = await api('GET', `${T()}/summary`); s._t = state.tenantId; s._at = Date.now(); omni.summary = s; return s; } catch { return null; }
  }

  // ============================================================
  // Billing alert banner (every page)
  // ============================================================
  async function paintBilling() {
    const s = await loadSummary(); const pg = page(); if (!pg || !s) return;
    $('#billing-banner')?.remove();
    if (!s.alerts?.length) return;
    const el = document.createElement('div'); el.id = 'billing-banner'; el.className = 'billing-banner';
    el.innerHTML = s.alerts.map((a) => `<div>${icon('alert')}<span><strong>${esc(a.text)}</strong>${a.detail ? ` <small>${esc(a.detail)}</small>` : ''}</span><a class="btn sm" href="${esc(a.link)}" target="_blank" rel="noopener">${icon('wallet', 'sm')}Top up Meta balance</a></div>`).join('');
    pg.prepend(el);
  }

  // ============================================================
  // Omni-Inbox
  // ============================================================
  function renderOmniInbox() {
    const ib = omni.inbox;
    page().innerHTML = `<div class="omni-inbox ${ib.active ? 'open' : ''}" id="omni-inbox">
      <aside class="oi-list"><div class="oi-filters" id="oi-filters">${[['all', 'All chats'], ['whatsapp', 'WhatsApp'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['unread', 'Unread'], ['hot', 'Hot leads']].map(([k, l]) => `<button class="filter ${ib.filter === k ? 'active' : ''}" data-k="${k}">${esc(l)}</button>`).join('')}</div>
        <div class="search" style="margin:0 12px 10px">${icon('search', 'sm')}<input class="input" id="oi-search" placeholder="Search name" value="${esc(ib.search)}" /></div>
        <div class="oi-items" id="oi-items"><div style="padding:16px;display:grid;gap:10px">${'<div class="skeleton" style="height:52px"></div>'.repeat(6)}</div></div></aside>
      <section class="oi-conv" id="oi-conv"><div class="no-chat"><div class="card card-pad"><h2>Unified inbox</h2><p class="muted">WhatsApp, Instagram and Facebook chats in one place. Pick a conversation.</p></div></div></section>
      <aside class="oi-card" id="oi-card"></aside></div>`;
    $$('#oi-filters .filter').forEach((b) => b.addEventListener('click', () => { ib.filter = b.dataset.k; $$('#oi-filters .filter').forEach((x) => x.classList.toggle('active', x === b)); loadInbox(); }));
    $('#oi-search').addEventListener('input', debounce((e) => { ib.search = e.target.value.trim(); loadInbox(); }, 300));
    loadInbox().then(() => { if (state.route.arg) openSocial(state.route.arg); });
  }
  async function loadInbox() {
    const ib = omni.inbox; const f = ib.filter;
    const wantWa = ['all', 'whatsapp', 'unread', 'hot'].includes(f); const wantSocial = f !== 'whatsapp';
    const q = new URLSearchParams(); if (ib.search) q.set('search', ib.search);
    const sq = new URLSearchParams(q); if (['instagram', 'facebook'].includes(f)) sq.set('channel', f); if (f === 'unread') sq.set('unread', '1'); if (f === 'hot') sq.set('hot', '1');
    const wq = new URLSearchParams(q); wq.set('limit', '60'); if (f === 'unread') wq.set('unread', 'true');
    const [wa, so] = await Promise.all([
      wantWa ? api('GET', `/chats/${state.tenantId}?${wq}`).catch(() => ({ data: [] })) : { data: [] },
      wantSocial ? api('GET', `${T()}/threads?${sq}`).catch(() => ({ data: [] })) : { data: [] },
    ]);
    let waItems = (wa.data || []).map((l) => ({ key: `wa:${l.phone}`, channel: 'whatsapp', name: l.name || `+${l.phone}`, preview: l.lastMessagePreview, at: l.lastMessageAt, unread: l.unreadCount, ai: !l.botPaused, phone: l.phone, hot: ['QUALIFIED', 'CONVERTED'].includes(l.status) || !!l.bookedAt }));
    if (f === 'hot') waItems = waItems.filter((x) => x.hot);
    const soItems = (so.data || []).map((t) => ({ key: t._id, channel: t.channel, name: t.name || (t.channel === 'instagram' ? 'Instagram user' : 'Messenger user'), preview: t.lastPreview, at: t.lastMessageAt, unread: t.unread, ai: !t.aiPaused, source: t.source, hot: t.hot }));
    ib.items = [...waItems, ...soItems].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    paintInboxList();
  }
  function paintInboxList() {
    const ib = omni.inbox; const el = $('#oi-items'); if (!el) return;
    if (!ib.items.length) { el.innerHTML = '<div class="empty"><p>No conversations here yet.</p></div>'; return; }
    el.innerHTML = ib.items.map((x) => `<button class="oi-item ${ib.active === x.key ? 'active' : ''}" data-key="${esc(x.key)}">
      <span class="oi-av">${avatar(x.name, x.key)}${chBadge(x.channel)}</span>
      <span class="oi-main"><span class="row"><strong>${esc(x.name)}</strong><span class="spacer"></span><small class="muted">${esc(shortWhen(x.at))}</small></span>
        <span class="row"><small class="muted oi-prev">${esc(x.preview || '')}</small><span class="spacer"></span>${x.unread ? `<span class="badge">${x.unread}</span>` : ''}</span>
        <span class="row" style="gap:6px"><span class="pill ${x.ai ? 'd-READ' : 'd-QUEUED'}">${x.ai ? 'AI Active' : 'Human Taken Over'}</span>${x.hot ? '<span class="pill d-FAILED">🔥 Hot</span>' : ''}</span></span></button>`).join('');
    $$('.oi-item', el).forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.key;
      if (k.startsWith('wa:')) { location.hash = `#/inbox/${k.slice(3)}`; return; }
      history.replaceState(null, '', `#/home/${k}`); openSocial(k);
    }));
  }
  async function openSocial(id) {
    const ib = omni.inbox; ib.active = id; paintInboxList();
    $('#omni-inbox')?.classList.add('open');
    const conv = $('#oi-conv'); conv.innerHTML = '<div style="padding:20px"><div class="skeleton" style="height:240px"></div></div>';
    let r; try { r = await api('GET', `${T()}/threads/${id}/messages`); } catch (err) { conv.innerHTML = `<div class="empty"><p>${esc(err.message)}</p></div>`; return; }
    ib.thread = r.thread; ib.contact = r.contact; ib.messages = r.messages;
    const it = ib.items.find((x) => x.key === id); if (it) { it.unread = 0; paintInboxList(); }
    paintConv(); paintCard();
  }
  function paintConv() {
    const ib = omni.inbox; const t = ib.thread; const conv = $('#oi-conv'); if (!t || !conv) return;
    const open = t.lastInboundAt && Date.now() - new Date(t.lastInboundAt) < 24 * 3600e3;
    conv.innerHTML = `<div class="conv-head"><button class="btn icon ghost" id="oi-back" aria-label="Back">${icon('back')}</button>${avatar(t.name, t._id)}<div class="grow"><strong>${esc(t.name || 'Customer')}</strong><small class="muted">${chBadge(t.channel)} ${esc(CH[t.channel].label)}${t.source ? ` · ${esc(t.source)}` : ''}</small></div>
        <label class="switch" title="When off, the AI stops replying in this chat"><input type="checkbox" id="oi-ai" ${t.aiPaused ? '' : 'checked'} /><span class="track"></span>AI</label></div>
      <div class="messages oi-messages" id="oi-messages">${ib.messages.map((m) => `<div class="msg ${m.direction === 'in' ? 'in' : 'out'}"><div class="bubble">${m.meta?.storyReply ? '<small class="muted">↩ Replied to your story</small><br>' : ''}${esc(m.text)}<span class="meta">${esc(m.sentBy === 'customer' ? '' : m.sentBy === 'ai' ? 'AI · ' : m.sentBy === 'automation' ? 'Auto · ' : 'You · ')}${esc(new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</span></div></div>`).join('') || '<p class="muted" style="text-align:center">No messages yet</p>'}</div>
      <div class="composer">${open ? `<textarea class="input" id="oi-text" rows="1" placeholder="Reply as a person (pauses the AI for this chat)"></textarea><button class="btn primary" id="oi-send">${icon('send')}</button>` : `<div class="composer-note">${icon('clock', 'sm')} Meta's 24-hour window is closed — you can reply after the customer messages again. Move them to WhatsApp for follow-ups.</div>`}</div>`;
    hydrateIcons(conv);
    const m = $('#oi-messages'); m.scrollTop = m.scrollHeight;
    $('#oi-back').addEventListener('click', () => { ib.active = null; $('#omni-inbox').classList.remove('open'); history.replaceState(null, '', '#/home'); });
    $('#oi-ai').addEventListener('change', async (e) => { try { const r = await api('PATCH', `${T()}/threads/${t._id}`, { aiPaused: !e.target.checked }); ib.thread = r.thread; const it = ib.items.find((x) => x.key === t._id); if (it) { it.ai = !r.thread.aiPaused; paintInboxList(); } toast(e.target.checked ? 'AI is answering this chat' : 'You took over this chat'); } catch (err) { toast('Could not change', err.message, { kind: 'error' }); } });
    $('#oi-send')?.addEventListener('click', async (e) => {
      const ta = $('#oi-text'); const text = ta.value.trim(); if (!text) return;
      await busy(e.currentTarget, async () => { try { await api('POST', `${T()}/threads/${t._id}/messages`, { text }); ta.value = ''; ib.thread.aiPaused = true; } catch (err) { toast('Not sent', err.message, { kind: 'error' }); } });
    });
    $('#oi-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#oi-send').click(); } });
  }
  function leadCardHtml(c, extra = '') {
    if (!c) return '<p class="muted small">No CRM card yet.</p>';
    const ans = Object.entries(c.answers || {}).filter(([, v]) => v && typeof v !== 'object').slice(0, 12);
    return `<div class="details-section"><h4>Lead source</h4><p style="margin:0"><strong>${esc(c.source || 'Unknown')}</strong></p>${c.assignedTo ? `<small class="muted">Assigned to ${esc(c.assignedTo)}</small>` : ''}</div>
      <div class="details-section"><h4>Contact</h4><dl class="kv"><dt>WhatsApp</dt><dd>${c.waPhone ? `<a href="#/inbox/${esc(c.waPhone)}">+${esc(c.waPhone)}</a>` : '<span class="muted">Not shared yet</span>'}</dd>${c.email ? `<dt>Email</dt><dd>${esc(c.email)}</dd>` : ''}</dl></div>
      ${ans.length ? `<div class="details-section"><h4>Answers collected</h4><dl class="kv">${ans.map(([k, v]) => `<dt>${esc(k.replace(/_/g, ' '))}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>` : ''}
      <div class="details-section"><h4>Stage</h4><div class="stage-btns" data-cid="${esc(c._id)}">${STAGES.filter(([k]) => k !== 'new').map(([k, l, col]) => `<button type="button" class="btn sm stage-${col} ${c.stage === k ? 'on' : ''}" data-stage="${k}">${esc(l.replace('Call / ', '').replace('AI ', ''))}</button>`).join('')}</div>
        <small class="muted">Current: ${esc(stageLabel(c.stage))}${c.capiSent && Object.keys(c.capiSent).length ? ' · sent to Meta ✓' : ''}</small></div>${extra}`;
  }
  function bindStageButtons(root, onDone) {
    $$('.stage-btns button', root).forEach((b) => b.addEventListener('click', async () => {
      const cid = b.closest('.stage-btns').dataset.cid; let value;
      if (b.dataset.stage === 'won') { value = prompt('Deal value (optional, for ad ROI):', ''); if (value === null) return; }
      try {
        const r = await api('PATCH', `${T()}/contacts/${cid}`, { stage: b.dataset.stage, ...(value ? { value: Number(value) } : {}) });
        toast(`Marked ${stageLabel(b.dataset.stage)}`, r.capi?.sent ? `Meta Conversions API: ${r.capi.sent} sent` : '');
        onDone?.(r.contact);
      } catch (err) { toast('Could not update', err.message, { kind: 'error' }); }
    }));
  }
  function paintCard() {
    const ib = omni.inbox; const el = $('#oi-card'); if (!el) return;
    el.innerHTML = `<div class="details-head">${avatar(ib.thread?.name, ib.thread?._id)}<div class="name">${esc(ib.thread?.name || 'Customer')}</div></div>${leadCardHtml(ib.contact)}`;
    hydrateIcons(el);
    bindStageButtons(el, (c) => { ib.contact = c; paintCard(); });
  }
  /** WhatsApp inbox: adds source + stage buttons to the customer details panel. */
  async function decorateDetails(el, lead) {
    if (!el || !lead) return;
    let c = null; try { c = (await api('GET', `${T()}/contacts/wa/${lead.phone}`)).contact; } catch { /* */ }
    if (state.inbox?.lead?.phone !== lead.phone || !el.isConnected) return;
    $('#lead-card-omni', el)?.remove();
    const box = document.createElement('div'); box.id = 'lead-card-omni';
    box.innerHTML = c ? leadCardHtml(c) : `<div class="details-section"><h4>Stage</h4><div class="stage-btns" data-wa="${esc(lead.phone)}">${STAGES.filter(([k]) => k !== 'new').map(([k, l, col]) => `<button type="button" class="btn sm stage-${col}" data-stage="${k}">${esc(l.replace('Call / ', '').replace('AI ', ''))}</button>`).join('')}</div></div>`;
    const anchor = el.querySelector('.details-head'); anchor ? anchor.after(box) : el.prepend(box);
    hydrateIcons(box);
    if (c) bindStageButtons(box, () => decorateDetails(el, lead));
    else $$('.stage-btns button', box).forEach((b) => b.addEventListener('click', async () => { try { await api('PATCH', `${T()}/contacts/new`, { waPhone: lead.phone, stage: b.dataset.stage }); toast(`Marked ${stageLabel(b.dataset.stage)}`); decorateDetails(el, lead); } catch (err) { toast('Could not update', err.message, { kind: 'error' }); } }));
  }

  // ============================================================
  // WhatsApp screen
  // ============================================================
  async function renderWhatsApp() {
    const tab = omni.wa.tab;
    page().innerHTML = `<div class="page-inner">${head('WhatsApp', 'Your WhatsApp AI agent: booking flow, broadcasts & drips, templates and billing.', '<a class="btn" href="#/inbox">' + icon('chat') + 'Open inbox</a>')}
      <div class="grid-3 omni-links">
        <a class="card card-pad link-card" href="#/flow"><span class="section-icon">${icon('layers')}</span><div><strong>AI & booking flow</strong><small>Date / time / location steps + AI fallback</small></div></a>
        <a class="card card-pad link-card" href="#/ai"><span class="section-icon indigo">${icon('sparkle')}</span><div><strong>AI assistant rules</strong><small>Llama 3.3 replies, hand-over, languages</small></div></a>
        <a class="card card-pad link-card" href="#/broadcast"><span class="section-icon amber">${icon('megaphone')}</span><div><strong>Broadcasts</strong><small>Send a template to a segment now or later</small></div></a></div>
      ${tabsHtml('wa-tabs', [['templates', 'Template manager'], ['drips', 'Drip follow-ups'], ['health', 'Connection & billing']], tab)}
      <div id="wa-body" class="stack"><div class="skeleton" style="height:200px"></div></div></div>`;
    bindTabs('wa-tabs', (k) => { omni.wa.tab = k; renderWhatsApp(); hydrateIcons(page()); });
    if (tab === 'templates') return waTemplates();
    if (tab === 'drips') return waDrips();
    return waHealth();
  }
  async function waTemplates() {
    const body = $('#wa-body');
    body.innerHTML = `<div class="overview-grid"><div class="card"><div class="card-head"><span class="section-icon indigo">${icon('template')}</span><div><h2>Your templates</h2><p>Live status from Meta</p></div><span class="spacer"></span><button class="btn sm" id="tpl-refresh">${icon('refresh', 'sm')}Refresh</button></div><div class="table-wrap" id="tpl-list"><div style="padding:16px"><div class="skeleton" style="height:120px"></div></div></div></div>
      <form class="card" id="tpl-new"><div class="card-head"><span class="section-icon">${icon('plus')}</span><div><h2>New template</h2><p>Submitted to Meta for review (usually minutes)</p></div></div>
        <div class="card-body stack">
          <div class="grid-2"><label class="field"><span>Name</span><input class="input" name="name" placeholder="visit_reminder_v1" pattern="[a-z0-9_]+" required /></label>
            <label class="field"><span>Category</span><select name="category"><option>MARKETING</option><option>UTILITY</option></select></label></div>
          <div class="grid-2"><label class="field"><span>Language</span><select name="language"><option value="en">English</option><option value="te">Telugu</option><option value="hi">Hindi</option><option value="ta">Tamil</option><option value="kn">Kannada</option></select></label>
            <label class="field"><span>Quick-reply buttons (comma separated)</span><input class="input" name="buttons" placeholder="Book a visit, Call me" /></label></div>
          <label class="field"><span>Message — use {{1}}, {{2}} for name etc.</span><textarea class="input" name="body" rows="5" required placeholder="Hi {{1}}, thanks for your interest in …"></textarea></label>
          <label class="field"><span>Footer (optional)</span><input class="input" name="footer" maxlength="60" /></label>
          <div class="row"><button class="btn" type="button" id="tpl-ai">${icon('sparkle')}Write with AI</button><span class="spacer"></span><button class="btn primary" type="submit">${icon('send')}Submit to Meta</button></div></div></form></div>`;
    hydrateIcons(body);
    const load = async () => {
      const el = $('#tpl-list');
      try {
        const r = await api('GET', `${T()}/wa/templates`);
        if (r.notConnected) { el.innerHTML = `<div class="card-pad">${notConnected('WhatsApp Business account')}</div>`; return; }
        el.innerHTML = r.data.length ? `<table class="table"><thead><tr><th>Name</th><th>Language</th><th>Category</th><th>Status</th></tr></thead><tbody>${r.data.map((t) => `<tr><td><code>${esc(t.name)}</code></td><td>${esc(t.language)}</td><td>${esc(t.category)}</td><td><span class="pill ${t.status === 'APPROVED' ? 'd-READ' : t.status === 'REJECTED' ? 'd-FAILED' : 'd-QUEUED'}" ${t.rejected_reason && t.rejected_reason !== 'NONE' ? `title="${esc(t.rejected_reason)}"` : ''}>${esc(t.status === 'APPROVED' ? 'Approved' : t.status === 'REJECTED' ? 'Rejected' : 'Pending')}</span></td></tr>`).join('')}</tbody></table>` : '<div class="empty"><p>No templates yet.</p></div>';
      } catch (err) { el.innerHTML = `<div class="card-pad"><div class="banner red">${icon('alert')}<div>${esc(err.message)}</div></div></div>`; hydrateIcons(el); }
    };
    load();
    $('#tpl-refresh').addEventListener('click', load);
    $('#tpl-ai').addEventListener('click', async (e) => { const brief = prompt('What is the message about? (e.g. "weekend site visit offer for 2BHK flats")'); if (!brief) return; await busy(e.currentTarget, async () => { try { $('#tpl-new').body.value = (await api('POST', `${T()}/ai/write`, { kind: 'template', brief })).result; } catch (err) { toast('AI failed', err.message, { kind: 'error' }); } }); });
    $('#tpl-new').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      await busy($('button[type=submit]', f), async () => {
        try { const r = await api('POST', `${T()}/wa/templates`, { name: f.name.value.trim(), category: f.category.value, language: f.language.value, body: f.body.value, footer: f.footer.value, buttons: f.buttons.value.split(',').map((x) => x.trim()).filter(Boolean) }); toast('Submitted to Meta', `Status: ${r.status || 'PENDING'}`); f.reset(); load(); }
        catch (err) { toast('Meta refused the template', err.message, { kind: 'error', timeout: 9000 }); }
      });
    });
  }
  async function waDrips() {
    const body = $('#wa-body');
    let drips = []; try { drips = (await api('GET', `${T()}/drips`)).data; } catch (err) { body.innerHTML = `<div class="banner red">${esc(err.message)}</div>`; return; }
    const seg = { not_booked: "Didn't book", all: 'All new leads', not_replied: "Didn't reply" };
    body.innerHTML = `<div class="card"><div class="card-head"><span class="section-icon amber">${icon('clock')}</span><div><h2>Drip campaigns</h2><p>Automatic Day 1 / Day 3 / Day 7 WhatsApp follow-ups (approved templates)</p></div><span class="spacer"></span><button class="btn primary sm" id="drip-new">${icon('plus', 'sm')}New drip</button></div>
      ${drips.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Who</th><th>Steps</th><th>Sent</th><th>On</th><th></th></tr></thead><tbody>${drips.map((d) => `<tr><td><strong>${esc(d.name)}</strong></td><td>${esc(seg[d.segment])}</td><td>${d.steps.map((s) => `<span class="pill plain">Day ${s.day}: ${esc(s.template)}</span>`).join(' ')}</td><td>${d.sent}</td>
        <td><label class="switch"><input type="checkbox" data-toggle="${d._id}" ${d.active ? 'checked' : ''}/><span class="track"></span></label></td><td><button class="btn sm ghost" data-edit="${d._id}">${icon('edit', 'sm')}</button><button class="btn sm ghost" data-del="${d._id}">${icon('trash', 'sm')}</button></td></tr>`).join('')}</tbody></table></div>`
        : '<div class="empty"><p>No drips yet. Example: Day 1 "thanks_for_enquiry", Day 3 "site_visit_offer", Day 7 "last_chance".</p></div>'}</div>`;
    hydrateIcons(body);
    const edit = (d) => modal(`<div class="card-head"><span class="section-icon amber">${icon('clock')}</span><div><h2>${d ? 'Edit' : 'New'} drip</h2><p>Sent to leads N days after they first came in</p></div></div>
      <form class="card-body stack" id="drip-form"><label class="field"><span>Name</span><input class="input" name="name" required value="${esc(d?.name || '')}" placeholder="New enquiry follow-up" /></label>
        <label class="field"><span>Who gets it</span><select name="segment">${Object.entries(seg).map(([k, l]) => `<option value="${k}" ${d?.segment === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <div id="drip-steps" class="stack">${(d?.steps?.length ? d.steps : [{ day: 1 }, { day: 3 }, { day: 7 }]).map((s) => stepRow(s)).join('')}</div>
        <button type="button" class="btn sm" id="add-step">${icon('plus', 'sm')}Add step</button>
        <span class="hint">Template parameters: {name} = customer name, {business} = your business name.</span>
        <div class="modal-foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, {
      onMount: (root, close) => {
        $('#add-step', root).addEventListener('click', () => $('#drip-steps', root).insertAdjacentHTML('beforeend', stepRow({ day: 1 })));
        $('#drip-form', root).addEventListener('submit', async (e) => {
          e.preventDefault(); const f = e.target;
          const steps = $$('.drip-step', root).map((r) => ({ day: Number($('[name=day]', r).value), template: $('[name=template]', r).value.trim(), language: $('[name=language]', r).value.trim() || 'en', params: $('[name=params]', r).value }));
          try { await api(d ? 'PUT' : 'POST', `${T()}/drips${d ? `/${d._id}` : ''}`, { name: f.name.value, segment: f.segment.value, steps, active: d ? d.active : true }); close(); toast('Drip saved'); waDrips(); }
          catch (err) { toast('Could not save', err.message, { kind: 'error' }); }
        });
      },
    });
    const stepRow = (s) => `<div class="drip-step grid-4"><label class="field"><span>Day</span><input class="input" name="day" type="number" min="0" max="60" value="${esc(s.day ?? 1)}" /></label><label class="field"><span>Template</span><input class="input" name="template" value="${esc(s.template || '')}" placeholder="template_name" /></label><label class="field"><span>Lang</span><input class="input" name="language" value="${esc(s.language || 'en')}" /></label><label class="field"><span>Params</span><input class="input" name="params" value="${esc((s.params || []).join(', '))}" placeholder="{name}, {business}" /></label></div>`;
    $('#drip-new').addEventListener('click', () => edit(null));
    $$('[data-edit]', body).forEach((b) => b.addEventListener('click', () => edit(drips.find((d) => d._id === b.dataset.edit))));
    $$('[data-del]', body).forEach((b) => b.addEventListener('click', async () => { if (!confirm('Delete this drip?')) return; await api('DELETE', `${T()}/drips/${b.dataset.del}`); waDrips(); }));
    $$('[data-toggle]', body).forEach((b) => b.addEventListener('change', async () => { const d = drips.find((x) => x._id === b.dataset.toggle); try { await api('PUT', `${T()}/drips/${d._id}`, { ...d, active: b.checked }); toast(b.checked ? 'Drip on' : 'Drip paused'); } catch (err) { toast('Could not change', err.message, { kind: 'error' }); } }));
  }
  async function waHealth() {
    const body = $('#wa-body');
    let r; try { r = await api('GET', `${T()}/wa/health`); } catch (err) { body.innerHTML = `<div class="banner red">${esc(err.message)}</div>`; return; }
    const p = r.phone || {};
    body.innerHTML = `<div class="grid-2"><div class="card card-pad stack"><div class="row"><span class="section-icon">${icon('phone')}</span><h2>Connection health</h2></div>
        ${!r.connected ? notConnected('WhatsApp number') : r.error ? `<div class="banner red">${icon('alert')}<div>${esc(r.error)}</div></div>` : `<dl class="kv"><dt>Number</dt><dd>${esc(p.display_phone_number || '—')}</dd><dt>Name</dt><dd>${esc(p.verified_name || '—')} ${p.name_status ? `<small class="muted">(${esc(p.name_status)})</small>` : ''}</dd><dt>Status</dt><dd><span class="pill ${p.status === 'CONNECTED' ? 'd-READ' : 'd-QUEUED'}">${esc(p.status || '—')}</span></dd><dt>Quality</dt><dd>${esc(p.quality_rating || '—')}</dd><dt>Daily limit</dt><dd>${esc(p.messaging_limit_tier || '—')}</dd></dl>`}</div>
      <div class="card card-pad stack"><div class="row"><span class="section-icon amber">${icon('wallet')}</span><h2>WhatsApp billing</h2></div>
        ${r.billingError ? `<div class="banner red">${icon('alert')}<div><strong>Payment problem — template messages are paused.</strong><br><small>${esc(r.billingError)}</small></div></div>` : `<div class="banner green">${icon('check')}<div>No payment problems reported by Meta.</div></div>`}
        <p class="muted small">You pay Meta directly for WhatsApp conversations (UPI / card). Click-to-WhatsApp ad chats are free for 72 hours.</p>
        <a class="btn primary" href="${esc(r.billingLink)}" target="_blank" rel="noopener">${icon('external')}Top up Meta balance</a></div></div>`;
    hydrateIcons(body);
  }

  // ============================================================
  // Instagram screen
  // ============================================================
  async function renderInstagram() {
    const s = await loadSummary(true); const conn = s?.connection;
    const tab = omni.ig.tab;
    page().innerHTML = `<div class="page-inner">${head('Instagram', conn?.igUsername ? `Automations for <strong>@${esc(conn.igUsername)}</strong>` : 'Comment-to-DM, story replies, mentions and DM icebreakers.')}
      ${conn?.igUserId ? '' : notConnected('Instagram business account')}
      ${tabsHtml('ig-tabs', [['comments', 'Comment-to-DM'], ['stories', 'Story & mention triggers'], ['dm', 'DM icebreakers & AI']], tab)}<div id="ig-body" class="stack"></div></div>`;
    bindTabs('ig-tabs', (k) => { omni.ig.tab = k; renderInstagram().then(() => hydrateIcons(page())); });
    if (tab === 'comments') return commentRules('instagram', $('#ig-body'));
    if (tab === 'stories') return storyTriggers(conn, $('#ig-body'));
    return icebreakers(conn, 'instagram', $('#ig-body'));
  }
  async function commentRules(channel, body) {
    body.innerHTML = '<div class="skeleton" style="height:220px"></div>';
    const [media, rules] = await Promise.all([
      api('GET', `${T()}/${channel === 'instagram' ? 'ig/media' : 'fb/posts'}`).catch((err) => ({ data: [], error: err.message })),
      api('GET', `${T()}/rules`).then((r) => r.data.filter((x) => x.channel === channel)).catch(() => []),
    ]);
    const items = (media.data || []).map((m) => channel === 'instagram'
      ? { id: m.id, caption: m.caption || '', thumb: m.thumbnail_url || m.media_url, type: m.media_product_type === 'REELS' ? 'Reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : 'Post', link: m.permalink, comments: m.comments_count }
      : { id: m.id, caption: m.message || '', thumb: m.full_picture, type: 'Post', link: m.permalink_url });
    const ruleFor = (id) => rules.filter((r) => r.mediaId === id);
    body.innerHTML = `${media.error ? `<div class="banner red">${icon('alert')}<div>${esc(media.error)}</div></div>` : ''}
      <div class="card"><div class="card-head"><span class="section-icon">${icon('reply')}</span><div><h2>Keyword rules</h2><p>Someone comments a keyword → public reply + private DM${channel === 'instagram' ? ' (optional follow-gate)' : ' in Messenger'}</p></div><span class="spacer"></span><button class="btn primary sm" id="rule-any">${icon('plus', 'sm')}Rule for all posts</button></div>
        ${rules.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Post</th><th>Keywords</th><th>DM</th><th>Triggered</th><th>On</th><th></th></tr></thead><tbody>${rules.map((r) => `<tr><td>${r.mediaId ? `${r.mediaThumb ? `<img class="thumb-xs" src="${esc(r.mediaThumb)}" alt="" />` : ''} ${esc((r.mediaCaption || 'Post').slice(0, 40))}` : '<strong>All posts</strong>'}</td><td>${r.keywords.length ? r.keywords.map((k) => `<span class="pill plain">${esc(k)}</span>`).join(' ') : '<span class="muted">any comment</span>'}</td><td class="muted small">${esc(r.dmText.slice(0, 60))}${r.followGate ? ' · 🔒 follow-gate' : ''}</td><td>${r.hits}</td>
          <td><label class="switch"><input type="checkbox" data-rt="${r._id}" ${r.active ? 'checked' : ''}/><span class="track"></span></label></td><td><button class="btn sm ghost" data-re="${r._id}">${icon('edit', 'sm')}</button><button class="btn sm ghost" data-rd="${r._id}">${icon('trash', 'sm')}</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><p>No rules yet — pick a post below or make one rule for all posts.</p></div>'}</div>
      <div class="card"><div class="card-head"><span class="section-icon indigo">${icon('image')}</span><div><h2>Your ${channel === 'instagram' ? 'Reels & posts' : 'Page posts'}</h2><p>Click one to set its trigger keywords</p></div></div>
        <div class="media-grid">${items.length ? items.map((m) => `<button type="button" class="media-tile" data-mid="${esc(m.id)}">${m.thumb ? `<img src="${esc(m.thumb)}" alt="" loading="lazy" />` : `<div class="media-ph">${icon('image', 'lg')}</div>`}<span class="media-type">${esc(m.type)}</span>${ruleFor(m.id).length ? '<span class="media-on">⚡ Automated</span>' : ''}<small>${esc(m.caption.slice(0, 60) || '(no caption)')}</small></button>`).join('') : '<div class="empty" style="grid-column:1/-1"><p>No posts found.</p></div>'}</div></div>`;
    hydrateIcons(body);
    const open = (rule, m) => ruleModal(channel, rule, m, () => commentRules(channel, body));
    $('#rule-any').addEventListener('click', () => open(null, null));
    $$('[data-mid]', body).forEach((b) => b.addEventListener('click', () => { const m = items.find((x) => x.id === b.dataset.mid); open(ruleFor(m.id)[0] || null, m); }));
    $$('[data-re]', body).forEach((b) => b.addEventListener('click', () => { const r = rules.find((x) => x._id === b.dataset.re); open(r, r.mediaId ? { id: r.mediaId, caption: r.mediaCaption, thumb: r.mediaThumb } : null); }));
    $$('[data-rd]', body).forEach((b) => b.addEventListener('click', async () => { if (!confirm('Delete this rule?')) return; await api('DELETE', `${T()}/rules/${b.dataset.rd}`); commentRules(channel, body); }));
    $$('[data-rt]', body).forEach((b) => b.addEventListener('change', async () => { const r = rules.find((x) => x._id === b.dataset.rt); await api('PUT', `${T()}/rules/${r._id}`, { ...r, active: b.checked }).catch((err) => toast('Could not change', err.message, { kind: 'error' })); }));
  }
  function ruleFields(r = {}, channel = 'instagram') {
    return `<label class="field"><span>Trigger keywords (comma separated — empty = any comment)</span><input class="input" name="keywords" value="${esc((r.keywords || []).join(', '))}" placeholder="PRICE, LOCATION, LINK" /></label>
      <label class="field"><span>Public reply under the comment</span><input class="input" name="publicReply" value="${esc(r.publicReply ?? 'Sent to your DM! 📩')}" maxlength="500" /></label>
      <label class="field"><span>Private DM message</span><textarea class="input" name="dmText" rows="4" required placeholder="Hi! Here are the prices… Share your WhatsApp number and we'll send the brochure.">${esc(r.dmText || '')}</textarea></label>
      ${channel === 'instagram' ? `<label class="switch"><input type="checkbox" name="followGate" ${r.followGate ? 'checked' : ''} /><span class="track"></span>Follow-gate: only send the details to followers</label>
      <label class="field"><span>Follow-gate message</span><input class="input" name="followGateText" value="${esc(r.followGateText || 'Follow us and tap the button to get the details 👇')}" /></label>` : ''}`;
  }
  const readRule = (f) => ({ keywords: f.keywords.value.split(',').map((x) => x.trim()).filter(Boolean), publicReply: f.publicReply.value, dmText: f.dmText.value, followGate: !!f.followGate?.checked, followGateText: f.followGateText?.value || '' });
  function ruleModal(channel, rule, m, done) {
    modal(`<div class="card-head">${m?.thumb ? `<img class="thumb-sm" src="${esc(m.thumb)}" alt="" />` : `<span class="section-icon">${icon('reply')}</span>`}<div><h2>${rule ? 'Edit' : 'New'} comment automation</h2><p>${m ? esc((m.caption || 'Post').slice(0, 70)) : 'Applies to every post'}</p></div></div>
      <form class="card-body stack" id="rule-form">${ruleFields(rule || {}, channel)}<div class="modal-foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">${icon('check')}Save automation</button></div></form>`, {
      onMount: (root, close) => $('#rule-form', root).addEventListener('submit', async (e) => {
        e.preventDefault();
        const b = { channel, mediaId: m?.id || null, mediaCaption: m?.caption || '', mediaThumb: m?.thumb || '', ...readRule(e.target), active: rule ? rule.active : true };
        try { await api(rule ? 'PUT' : 'POST', `${T()}/rules${rule ? `/${rule._id}` : ''}`, b); close(); toast('Automation saved'); done(); } catch (err) { toast('Could not save', err.message, { kind: 'error' }); }
      }),
    });
  }
  function storyTriggers(conn, body) {
    const s = conn?.settings || {};
    body.innerHTML = `<form class="card" id="story-form"><div class="card-head"><span class="section-icon amber">${icon('sparkle')}</span><div><h2>Story & mention triggers</h2><p>Auto-DM people who reply to your Story or tag @${esc(conn?.igUsername || 'yourbusiness')}</p></div></div>
      <div class="card-body stack"><label class="switch"><input type="checkbox" name="storyReplies" ${s.storyReplies ? 'checked' : ''}/><span class="track"></span>Auto-DM story replies</label>
        <label class="field"><span>Story reply message</span><textarea class="input" name="storyReplyText" rows="3">${esc(s.storyReplyText || 'Thanks for replying to our story! 🙌 Want the details on WhatsApp? Share your number.')}</textarea></label>
        <label class="switch"><input type="checkbox" name="mentions" ${s.mentions ? 'checked' : ''}/><span class="track"></span>Auto-DM when someone tags us</label>
        <label class="field"><span>Mention message</span><textarea class="input" name="mentionText" rows="3">${esc(s.mentionText || 'Thanks for the shout-out! ❤️ Here is a special offer for you…')}</textarea></label>
        <div class="row"><span class="spacer"></span><button class="btn primary" type="submit">${icon('check')}Save</button></div></div></form>`;
    hydrateIcons(body);
    $('#story-form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; try { await api('PUT', `${T()}/settings`, { storyReplies: f.storyReplies.checked, storyReplyText: f.storyReplyText.value, mentions: f.mentions.checked, mentionText: f.mentionText.value }); toast('Saved'); omni.summary = null; } catch (err) { toast('Could not save', err.message, { kind: 'error' }); } });
  }
  function icebreakers(conn, channel, body) {
    const s = conn?.settings || {}; const key = channel === 'instagram' ? 'igIcebreakers' : 'fbIcebreakers'; const aiKey = channel === 'instagram' ? 'igAi' : 'messengerAi';
    const qs = s[key] || ['What are the prices?', 'Where are you located?', 'Can I book a visit?', 'Talk to a person'];
    body.innerHTML = `<div class="grid-2"><form class="card" id="ice-form"><div class="card-head"><span class="section-icon indigo">${icon('question')}</span><div><h2>DM icebreakers</h2><p>4 tappable starter questions for new ${channel === 'instagram' ? 'Instagram DM' : 'Messenger'} visitors</p></div></div>
        <div class="card-body stack">${[0, 1, 2, 3].map((i) => `<input class="input" name="q${i}" maxlength="80" value="${esc(qs[i] || '')}" placeholder="Question ${i + 1}" />`).join('')}
          <div class="row"><span class="spacer"></span><button class="btn primary" type="submit">${icon('check')}Publish to ${channel === 'instagram' ? 'Instagram' : 'Messenger'}</button></div></div></form>
      <div class="card card-pad stack"><div class="row"><span class="section-icon">${icon('bot')}</span><h2>AI replies</h2></div>
        <label class="switch"><input type="checkbox" id="ai-on" ${s[aiKey] === false ? '' : 'checked'} /><span class="track"></span>Let the AI answer ${channel === 'instagram' ? 'Instagram DMs' : 'Messenger chats'}</label>
        <p class="muted small">Uses the same AI brain as WhatsApp (your profile + knowledge base). It asks for the customer's WhatsApp number inside Meta's 24-hour window and moves the lead to WhatsApp.</p>
        <a class="btn" href="#/brain">${icon('book')}Edit AI brain</a></div></div>`;
    hydrateIcons(body);
    $('#ice-form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; await busy($('button[type=submit]', f), async () => { try { await api('POST', `${T()}/icebreakers`, { channel, questions: [0, 1, 2, 3].map((i) => f[`q${i}`].value) }); toast('Icebreakers published'); } catch (err) { toast('Meta refused', err.message, { kind: 'error' }); } }); });
    $('#ai-on').addEventListener('change', async (e) => { try { await api('PUT', `${T()}/settings`, { [aiKey]: e.target.checked }); toast(e.target.checked ? 'AI is on' : 'AI is off'); } catch (err) { toast('Could not change', err.message, { kind: 'error' }); } });
  }

  // ============================================================
  // Facebook screen
  // ============================================================
  async function renderFacebook() {
    const s = await loadSummary(true); const conn = s?.connection; const tab = omni.fb.tab;
    page().innerHTML = `<div class="page-inner">${head('Facebook', conn?.pageName ? `Automations for the Page <strong>${esc(conn.pageName)}</strong>` : 'Lead forms, comment-to-Messenger and Messenger AI.')}
      ${conn?.pageId ? '' : notConnected('Facebook Page')}
      ${tabsHtml('fb-tabs', [['forms', 'Instant lead form router'], ['comments', 'Comment-to-Messenger'], ['messenger', 'Messenger AI & icebreakers']], tab)}<div id="fb-body" class="stack"></div></div>`;
    bindTabs('fb-tabs', (k) => { omni.fb.tab = k; renderFacebook().then(() => hydrateIcons(page())); });
    if (tab === 'forms') return leadForms($('#fb-body'));
    if (tab === 'comments') return commentRules('facebook', $('#fb-body'));
    return icebreakers(conn, 'facebook', $('#fb-body'));
  }
  async function leadForms(body) {
    body.innerHTML = '<div class="skeleton" style="height:200px"></div>';
    let r; try { r = await api('GET', `${T()}/leadforms`); } catch (err) { body.innerHTML = `<div class="banner red">${esc(err.message)}</div>`; return; }
    body.innerHTML = `${r.warning ? `<div class="banner amber">${icon('alert')}<div>${esc(r.warning)}</div></div>` : ''}
      <div class="card"><div class="card-head"><span class="section-icon blue">${icon('list')}</span><div><h2>Facebook & Instagram instant forms</h2><p>When someone submits a form → instant WhatsApp welcome template + assign to a salesperson (in under 5 seconds)</p></div><span class="spacer"></span><button class="btn sm" id="lf-manual">${icon('plus', 'sm')}Add form by ID</button></div>
      ${r.data.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Form</th><th>Status</th><th>WhatsApp welcome</th><th>Assign to</th><th>Leads</th><th></th></tr></thead><tbody>${r.data.map((f) => `<tr><td><strong>${esc(f.name)}</strong><br><small class="muted">${esc(f.formId)}</small></td><td>${esc(f.status || '—')}</td><td>${f.route?.templateName ? `<code>${esc(f.route.templateName)}</code>` : '<span class="muted">Not set</span>'}</td><td>${esc(f.route?.assignTo || '—')}</td><td>${f.route?.leads ?? 0}${f.metaLeads != null ? ` <small class="muted">/ ${f.metaLeads} on Meta</small>` : ''}</td><td><button class="btn sm" data-fid="${esc(f.formId)}">${icon('edit', 'sm')}Map</button></td></tr>`).join('')}</tbody></table></div>` : '<div class="empty"><p>No instant forms found on your Page yet. Create one in Ads Hub (Lead Form goal) or Meta Ads Manager.</p></div>'}</div>`;
    hydrateIcons(body);
    const edit = (f) => modal(`<div class="card-head"><span class="section-icon blue">${icon('list')}</span><div><h2>${esc(f.name)}</h2><p>When someone submits this form…</p></div></div>
      <form class="card-body stack" id="lf-form"><label class="field"><span>Send WhatsApp template (approved)</span><input class="input" name="templateName" value="${esc(f.route?.templateName || '')}" placeholder="lead_welcome_v1" /></label>
        <div class="grid-2"><label class="field"><span>Language</span><input class="input" name="templateLanguage" value="${esc(f.route?.templateLanguage || 'en')}" /></label><label class="field"><span>Template parameters</span><input class="input" name="templateParams" value="${esc((f.route?.templateParams || ['{name}']).join(', '))}" placeholder="{name}, {business}" /></label></div>
        <label class="field"><span>Assign to salesperson</span><input class="input" name="assignTo" value="${esc(f.route?.assignTo || '')}" placeholder="Ravi" /></label>
        <label class="switch"><input type="checkbox" name="active" ${f.route?.active === false ? '' : 'checked'} /><span class="track"></span>Active</label>
        <div class="modal-foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, {
      onMount: (root, close) => $('#lf-form', root).addEventListener('submit', async (e) => {
        e.preventDefault(); const x = e.target;
        try { await api('PUT', `${T()}/leadforms/${f.formId}`, { formName: f.name, templateName: x.templateName.value.trim(), templateLanguage: x.templateLanguage.value.trim(), templateParams: x.templateParams.value, assignTo: x.assignTo.value, active: x.active.checked }); close(); toast('Form mapped'); leadForms(body); }
        catch (err) { toast('Could not save', err.message, { kind: 'error' }); }
      }),
    });
    $$('[data-fid]', body).forEach((b) => b.addEventListener('click', () => edit(r.data.find((f) => f.formId === b.dataset.fid))));
    $('#lf-manual').addEventListener('click', () => { const id = prompt('Instant form ID (digits, from Meta Ads Manager → Forms library):'); if (id && /^\d+$/.test(id.trim())) edit({ formId: id.trim(), name: `Form ${id.trim()}`, route: null }); });
  }

  // ============================================================
  // Content scheduler
  // ============================================================
  async function renderContent() {
    page().innerHTML = `<div class="page-inner">${head('Content scheduler', 'Plan Reels, photos and carousels for Instagram + your Facebook Page. Published automatically.', `<button class="btn primary" id="post-new">${icon('plus')}New post</button>`)}
      <div class="overview-grid"><div class="card"><div class="card-head"><span class="section-icon">${icon('calendar')}</span><div><h2 id="cal-title">Calendar</h2><p>Scheduled and published posts</p></div><span class="spacer"></span><button class="btn sm ghost" id="cal-prev">${icon('back', 'sm')}</button><button class="btn sm ghost" id="cal-next" style="transform:scaleX(-1)">${icon('back', 'sm')}</button></div><div id="cal" class="cal"></div></div>
        <div class="card"><div class="card-head"><span class="section-icon indigo">${icon('list')}</span><div><h2>Queue</h2><p>Next up and recent</p></div></div><div id="post-list" class="post-list"></div></div></div></div>`;
    hydrateIcons(page());
    let posts = []; try { posts = (await api('GET', `${T()}/posts`)).data; } catch (err) { toast('Could not load posts', err.message, { kind: 'error' }); }
    const m = omni.content.month || new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    omni.content.month = m;
    const paintCal = () => {
      const mm = omni.content.month; const first = new Date(mm); const startDay = (first.getDay() + 6) % 7; const days = new Date(mm.getFullYear(), mm.getMonth() + 1, 0).getDate();
      $('#cal-title').textContent = mm.toLocaleDateString([], { month: 'long', year: 'numeric' });
      const cells = []; for (let i = 0; i < startDay; i++) cells.push('<div class="cal-cell empty"></div>');
      for (let d = 1; d <= days; d++) {
        const dayPosts = posts.filter((p) => { const x = new Date(p.publishAt); return x.getFullYear() === mm.getFullYear() && x.getMonth() === mm.getMonth() && x.getDate() === d; });
        const today = new Date(); const isToday = today.getFullYear() === mm.getFullYear() && today.getMonth() === mm.getMonth() && today.getDate() === d;
        cells.push(`<div class="cal-cell ${isToday ? 'today' : ''}" data-day="${d}"><span class="cal-d">${d}</span>${dayPosts.map((p) => `<button type="button" class="cal-post st-${esc(p.status)}" data-pid="${p._id}" title="${esc(p.caption.slice(0, 80))}">${p.toInstagram ? '◉' : ''}${p.toFacebook ? 'ⓕ' : ''} ${esc(new Date(p.publishAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</button>`).join('')}</div>`);
      }
      $('#cal').innerHTML = `<div class="cal-head">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<span>${d}</span>`).join('')}</div><div class="cal-grid">${cells.join('')}</div>`;
      $$('.cal-post').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); postModal(posts.find((p) => p._id === b.dataset.pid)); }));
      $$('.cal-cell[data-day]').forEach((c) => c.addEventListener('dblclick', () => { const at = new Date(mm.getFullYear(), mm.getMonth(), Number(c.dataset.day), 10, 0); postModal(null, at); }));
    };
    const ST = { scheduled: ['Scheduled', 'd-QUEUED'], published: ['Published', 'd-READ'], partial: ['Partly published', 'd-DELIVERED'], failed: ['Failed', 'd-FAILED'], publishing: ['Publishing…', 'd-SENT'], draft: ['Draft', ''] };
    $('#post-list').innerHTML = posts.length ? posts.slice(0, 40).map((p) => `<button type="button" class="post-row" data-pid="${p._id}">${p.media[0] ? (/\.(mp4|mov)/i.test(p.media[0]) ? `<span class="thumb-sm vid">${icon('image')}</span>` : `<img class="thumb-sm" src="${esc(p.media[0])}" alt="" />`) : `<span class="thumb-sm">${icon('file')}</span>`}
      <span class="grow"><strong>${esc(p.caption.slice(0, 70) || '(no caption)')}</strong><small class="muted">${esc(new Date(p.publishAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))} · ${p.toInstagram ? 'Instagram ' : ''}${p.toFacebook ? 'Facebook' : ''}${p.rule ? ' · ⚡ DM rule' : ''}</small>${p.error ? `<small style="color:var(--danger)">${esc(p.error)}</small>` : ''}</span>
      <span class="pill ${ST[p.status]?.[1] || ''}">${esc(ST[p.status]?.[0] || p.status)}</span></button>`).join('') : '<div class="empty"><p>Nothing scheduled yet.</p></div>';
    hydrateIcons($('#post-list'));
    $$('.post-row').forEach((b) => b.addEventListener('click', () => postModal(posts.find((p) => p._id === b.dataset.pid))));
    $('#cal-prev').addEventListener('click', () => { omni.content.month = new Date(omni.content.month.getFullYear(), omni.content.month.getMonth() - 1, 1); paintCal(); });
    $('#cal-next').addEventListener('click', () => { omni.content.month = new Date(omni.content.month.getFullYear(), omni.content.month.getMonth() + 1, 1); paintCal(); });
    $('#post-new').addEventListener('click', () => postModal(null));
    paintCal();
  }
  function postModal(p, at) {
    const live = p && ['published', 'publishing'].includes(p.status);
    const media = [...(p?.media || [])];
    const when = p ? new Date(p.publishAt) : at || new Date(Date.now() + 3600e3);
    modal(`<div class="card-head"><span class="section-icon">${icon('calendar')}</span><div><h2>${p ? (live ? 'Post' : 'Edit post') : 'New post'}</h2><p>Instagram + Facebook Page</p></div></div>
      <form class="card-body stack" id="post-form">
        <div class="field"><span>Media</span><div class="media-pick" id="media-pick"></div>${live ? '' : `<label class="btn sm" style="width:max-content">${icon('upload', 'sm')}Upload photo / Reel<input type="file" id="media-file" accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime" multiple hidden /></label>`}<span class="hint">1 photo = post · several photos = carousel · MP4 video = Reel (9:16, up to 90 s works best).</span></div>
        <label class="field"><span>Caption</span><textarea class="input" name="caption" rows="6" maxlength="2200" ${live ? 'readonly' : ''}>${esc(p?.caption || '')}</textarea></label>
        ${live ? '' : `<div class="row"><button type="button" class="btn sm" id="cap-ai">${icon('sparkle', 'sm')}Generate caption with AI</button><span class="hint">Tip: end with "Comment PRICE for details" and attach a DM rule below.</span></div>`}
        <div class="row wrap"><label class="switch"><input type="checkbox" name="toInstagram" ${p ? (p.toInstagram ? 'checked' : '') : 'checked'} ${live ? 'disabled' : ''}/><span class="track"></span>Instagram</label><label class="switch"><input type="checkbox" name="toFacebook" ${p ? (p.toFacebook ? 'checked' : '') : 'checked'} ${live ? 'disabled' : ''}/><span class="track"></span>Facebook Page</label>
          <label class="field" style="margin-left:auto"><span>Publish at</span><input class="input" type="datetime-local" name="publishAt" value="${esc(localInput(when))}" ${live ? 'disabled' : ''}/></label></div>
        <details ${p?.rule ? 'open' : ''}><summary><strong>⚡ Attach a Comment-to-DM rule</strong> (goes live with the post)</summary><div class="stack" style="margin-top:10px">${ruleFields(p?.rule || { publicReply: 'Sent to your DM! 📩' })}</div></details>
        ${p?.error ? `<div class="banner red">${icon('alert')}<div>${esc(p.error)}</div></div>` : ''}
        <div class="modal-foot">${p && !live ? `<button class="btn danger" type="button" id="post-del">${icon('trash')}Delete</button>` : ''}<span class="spacer"></span><button class="btn" type="button" data-close>Close</button>
          ${live ? '' : `<button class="btn" type="button" id="post-now">${icon('send')}Publish now</button><button class="btn primary" type="submit">${icon('calendar')}Schedule</button>`}</div></form>`, {
      wide: true,
      onMount: (root, close) => {
        const paintMedia = () => { $('#media-pick', root).innerHTML = media.length ? media.map((u, i) => `<span class="media-chip">${/\.(mp4|mov)/i.test(u) ? `<video src="${esc(u)}" muted></video>` : `<img src="${esc(u)}" alt="" />`}${live ? '' : `<button type="button" data-rm="${i}" aria-label="Remove">×</button>`}</span>`).join('') : '<span class="muted small">No media yet</span>'; $$('[data-rm]', root).forEach((b) => b.addEventListener('click', () => { media.splice(Number(b.dataset.rm), 1); paintMedia(); })); };
        paintMedia();
        $('#media-file', root)?.addEventListener('change', async (e) => {
          for (const file of e.target.files) {
            toast('Uploading…', file.name, { kind: 'info', timeout: 2500 });
            try { const r = await uploadFile(`${T()}/media`, file); media.push(r.url); paintMedia(); } catch (err) { toast('Upload failed', err.message, { kind: 'error' }); }
          }
          e.target.value = '';
        });
        $('#cap-ai', root)?.addEventListener('click', async (e) => { const brief = prompt('What is this post about?', $('[name=caption]', root).value.slice(0, 200) || ''); if (!brief) return; await busy(e.currentTarget, async () => { try { $('[name=caption]', root).value = (await api('POST', `${T()}/ai/write`, { kind: 'caption', brief })).result; } catch (err) { toast('AI failed', err.message, { kind: 'error' }); } }); });
        const payload = (now) => { const f = $('#post-form', root); const rule = readRule(f); const isVideo = media.length && /\.(mp4|mov)/i.test(media[0]);
          return { media, caption: f.caption.value, toInstagram: f.toInstagram.checked, toFacebook: f.toFacebook.checked, publishAt: now ? new Date().toISOString() : new Date(f.publishAt.value).toISOString(), kind: isVideo ? 'reel' : media.length > 1 ? 'carousel' : media.length ? 'image' : 'text', rule: rule.dmText ? rule : null }; };
        const save = async (now) => {
          const saved = p ? (await api('PUT', `${T()}/posts/${p._id}`, payload(now)), p._id) : (await api('POST', `${T()}/posts`, payload(now))).post._id;
          if (now) { const r = await api('POST', `${T()}/posts/${saved}/publish`).catch((err) => ({ status: 'failed', error: err.message })); toast(r.status === 'published' ? 'Published! 🎉' : r.status === 'publishing' ? 'Instagram is processing the Reel — it goes live in a few minutes' : 'Not published', r.error || '', { kind: r.status === 'failed' ? 'error' : 'ok', timeout: 8000 }); }
          else toast('Scheduled', new Date(payload(false).publishAt).toLocaleString());
          close(); renderContent();
        };
        $('#post-form', root).addEventListener('submit', async (e) => { e.preventDefault(); await busy($('button[type=submit]', root), () => save(false).catch((err) => toast('Could not save', errText(err), { kind: 'error' }))); });
        $('#post-now', root)?.addEventListener('click', (e) => busy(e.currentTarget, () => save(true).catch((err) => toast('Could not publish', errText(err), { kind: 'error' }))));
        $('#post-del', root)?.addEventListener('click', async () => { if (!confirm('Delete this post?')) return; await api('DELETE', `${T()}/posts/${p._id}`); close(); renderContent(); });
      },
    });
  }

  // ============================================================
  // Ads Hub
  // ============================================================
  async function renderAds() {
    page().innerHTML = `<div class="page-inner">${head('Ads Hub', 'Launch Facebook + Instagram ads without leaving this app. You pay Meta directly.', `<button class="btn primary" id="ad-new">${icon('plus')}Launch an ad</button>`)}
      <div class="kpis ads-kpis" id="ads-kpis">${'<div class="card kpi"><div class="skeleton" style="height:48px"></div></div>'.repeat(5)}</div>
      <div class="card"><div class="card-head"><span class="section-icon">${icon('activity')}</span><div><h2>Live ROI</h2><p>Spend → Leads → Qualified → Closed deals</p></div><span class="spacer"></span><button class="btn sm" id="ads-refresh">${icon('refresh', 'sm')}Refresh from Meta</button></div><div class="table-wrap" id="ads-table"></div></div></div>`;
    hydrateIcons(page());
    $('#ad-new').addEventListener('click', () => adWizard());
    $('#ads-refresh').addEventListener('click', (e) => busy(e.currentTarget, () => loadAds(true)));
    loadAds(false);
  }
  async function loadAds(refresh) {
    const [acc, ads] = await Promise.all([api('GET', `${T()}/ads/account`).catch((err) => ({ error: err.message })), api('GET', `${T()}/ads${refresh ? '?refresh=1' : ''}`).catch((err) => ({ data: [], error: err.message }))]);
    if (!$('#ads-kpis')) return;
    const a = acc.account; const cur = a?.currency || 'INR';
    const tot = (ads.data || []).reduce((s, x) => ({ spend: s.spend + (x.insights.spend || 0), leads: s.leads + x.funnel.leads, closed: s.closed + x.funnel.closed }), { spend: 0, leads: 0, closed: 0 });
    $('#ads-kpis').innerHTML = [
      ['Ad account', a ? `<span class="pill ${a.bad ? 'd-FAILED' : 'd-READ'}">${esc(a.statusText)}</span>` : '<span class="muted">Not connected</span>', a ? esc(a.name) : '<a href="#/setup">Connect in Setup</a>'],
      ['Active spend', fmtMoney(tot.spend, cur), `${(ads.data || []).filter((x) => x.status === 'active').length} active ads`],
      ['Total leads', tot.leads.toLocaleString(), 'From Meta + CRM'],
      ['Cost per lead', tot.leads ? fmtMoney(tot.spend / tot.leads, cur) : '—', `${tot.closed} closed deals`],
      ['Balance due', a ? fmtMoney(a.balance, cur) : '—', `<a href="${esc(acc.billingLink || omni.summary?.billingLinks?.hub || '#')}" target="_blank" rel="noopener">Top up Meta ad balance ↗</a>`],
    ].map(([l, v, s]) => `<div class="card kpi"><span class="label">${esc(l)}</span><span class="value" style="font-size:22px">${v}</span><span class="sub">${s}</span></div>`).join('');
    const el = $('#ads-table');
    if (acc.error) el.insertAdjacentHTML('beforebegin', '');
    el.innerHTML = (ads.data || []).length ? `<table class="table"><thead><tr><th>Ad</th><th>Goal</th><th>Daily budget</th><th>Spend</th><th>Leads</th><th>Qualified</th><th>Closed</th><th>CPL</th><th>On</th></tr></thead><tbody>${ads.data.map((x) => `<tr><td><strong>${esc(x.name)}</strong>${x.error ? `<br><small style="color:var(--danger)">${esc(x.error)}</small>` : ''}</td><td>${esc(ads.goals?.[x.goal] || x.goal)}</td>
      <td><button class="btn sm ghost" data-budget="${x._id}" ${x.adsetId ? '' : 'disabled'}>${fmtMoney(x.dailyBudget, cur)} ✎</button></td><td>${fmtMoney(x.insights.spend || 0, cur)}</td><td>${x.funnel.leads}</td><td>${x.funnel.qualified}</td><td>${x.funnel.closed}</td><td>${x.cpl != null ? fmtMoney(x.cpl, cur) : '—'}</td>
      <td>${x.campaignId && x.status !== 'failed' ? `<label class="switch"><input type="checkbox" data-run="${x._id}" ${x.status === 'active' ? 'checked' : ''}/><span class="track"></span></label>` : `<span class="pill ${x.status === 'failed' ? 'd-FAILED' : ''}">${esc(x.status)}</span>`}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty"><span class="section-icon">${icon('megaphone', 'lg')}</span><h3>No ads yet</h3><p>Launch a Click-to-WhatsApp ad: chats from ads are free for 72 hours.</p></div>`;
    hydrateIcons(el);
    $$('[data-run]', el).forEach((b) => b.addEventListener('change', async () => { try { await api('POST', `${T()}/ads/${b.dataset.run}/status`, { active: b.checked }); toast(b.checked ? 'Ad running' : 'Ad paused'); } catch (err) { b.checked = !b.checked; toast('Meta refused', err.message, { kind: 'error' }); } }));
    $$('[data-budget]', el).forEach((b) => b.addEventListener('click', async () => { const v = prompt('New daily budget:'); if (!v) return; try { await api('POST', `${T()}/ads/${b.dataset.budget}/budget`, { dailyBudget: Number(v) }); toast('Budget updated'); loadAds(false); } catch (err) { toast('Meta refused', err.message, { kind: 'error' }); } }));
  }
  function adWizard() {
    const d = { goal: 'whatsapp', dailyBudget: 500, radiusKm: 10, ageMin: 22, ageMax: 55 };
    let step = 1; let forms = [];
    modal('<div id="adw"></div>', {
      wide: true,
      onMount: (root, close) => {
        const paint = () => {
          const g = { whatsapp: ['Click-to-WhatsApp', 'Opens a WhatsApp chat with your AI agent. Free messaging for 72 h.', 'chat'], instagram_dm: ['Click-to-Instagram DM', 'Opens an Instagram DM; the AI asks for their WhatsApp.', 'send'], lead_form: ['Instant Lead Form', 'A form inside Facebook/Instagram; leads get a WhatsApp welcome in seconds.', 'list'] };
          $('#adw', root).innerHTML = `<div class="card-head"><span class="section-icon">${icon('megaphone')}</span><div><h2>Launch an ad</h2><p>Step ${step} of 3 — ${['Goal & creative', 'Audience & budget', 'Review & launch'][step - 1]}</p></div></div>
          <div class="card-body stack">${step === 1 ? `<div class="goal-grid">${Object.entries(g).map(([k, [l, s, ic]]) => `<button type="button" class="goal ${d.goal === k ? 'on' : ''}" data-goal="${k}"><span class="section-icon">${icon(ic)}</span><strong>${l}</strong><small>${s}</small></button>`).join('')}</div>
            ${d.goal === 'lead_form' ? `<label class="field"><span>Instant form</span><select id="ad-form"><option value="">Pick a form…</option>${forms.map((f) => `<option value="${esc(f.formId)}" ${d.leadFormId === f.formId ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select><span class="hint">Create forms in Meta's Forms library; they appear here.</span></label>` : ''}
            <div class="field"><span>Photo or video</span><div class="row">${d.mediaUrl ? (d.isVideo ? `<video class="thumb-md" src="${esc(d.mediaUrl)}" muted></video>` : `<img class="thumb-md" src="${esc(d.mediaUrl)}" alt="" />`) : ''}<label class="btn sm">${icon('upload', 'sm')}Upload<input type="file" id="ad-file" accept="image/jpeg,image/png,video/mp4" hidden /></label><button type="button" class="btn sm" id="ad-from-post">${icon('image', 'sm')}Use a scheduled post</button></div></div>
            <label class="field"><span>Headline</span><input class="input" id="ad-headline" maxlength="80" value="${esc(d.headline || '')}" /></label>
            <label class="field"><span>Primary text</span><textarea class="input" id="ad-primary" rows="4">${esc(d.primary || '')}</textarea></label>
            <button type="button" class="btn sm" id="ad-ai" style="width:max-content">${icon('sparkle', 'sm')}Generate ad copy with AI</button>`
          : step === 2 ? `<div class="grid-2"><label class="field"><span>City / area</span><input class="input" id="ad-city" value="${esc(d.city || state.tenant?.profile?.address || '')}" placeholder="Gachibowli, Hyderabad" /></label><label class="field"><span>Radius (km)</span><input class="input" type="number" id="ad-radius" min="1" max="80" value="${d.radiusKm}" /></label></div>
            <div class="grid-2"><label class="field"><span>Age from</span><input class="input" type="number" id="ad-amin" min="18" max="65" value="${d.ageMin}" /></label><label class="field"><span>Age to</span><input class="input" type="number" id="ad-amax" min="18" max="65" value="${d.ageMax}" /></label></div>
            <label class="field"><span>Daily budget (${esc(omni.summary?.connection?.adCurrency || 'INR')})</span><input class="input" type="number" id="ad-budget" min="100" value="${d.dailyBudget}" /><span class="hint">≈ ${fmtMoney(d.dailyBudget * 30, omni.summary?.connection?.adCurrency)} per month. You can pause any time.</span></label>
            <label class="switch"><input type="checkbox" id="ad-housing" ${d.housing ? 'checked' : ''}/><span class="track"></span>Real-estate / housing ad (Meta special category: wider audience rules)</label>`
          : `<dl class="kv"><dt>Goal</dt><dd>${esc(g[d.goal][0])}</dd><dt>Where</dt><dd>${esc(d.city)} + ${d.radiusKm} km</dd><dt>Ages</dt><dd>${d.ageMin}–${d.ageMax}</dd><dt>Budget</dt><dd>${fmtMoney(d.dailyBudget, omni.summary?.connection?.adCurrency)} / day</dd><dt>Placements</dt><dd>Facebook + Instagram</dd><dt>Headline</dt><dd>${esc(d.headline || '—')}</dd><dt>Text</dt><dd>${esc(d.primary || '')}</dd></dl>
            <div class="banner blue">${icon('info')}<div>The ad is created on your Meta ad account and charged by Meta to your payment method. Make sure your <a href="${esc(omni.summary?.billingLinks?.ads || '#')}" target="_blank" rel="noopener">ad account has a payment method</a>.</div></div>`}
          </div><div class="modal-foot">${step > 1 ? '<button class="btn" type="button" id="adw-back">Back</button>' : '<button class="btn" type="button" data-close>Cancel</button>'}<span class="spacer"></span>${step < 3 ? '<button class="btn primary" type="button" id="adw-next">Next</button>' : `<button class="btn primary" type="button" id="adw-launch">${icon('send')}Launch on Facebook + Instagram</button>`}</div>`;
          hydrateIcons(root); $$('[data-close]', root).forEach((b) => b.addEventListener('click', close));
          const grab = () => {
            if (step === 1) { d.headline = $('#ad-headline', root).value; d.primary = $('#ad-primary', root).value; d.leadFormId = $('#ad-form', root)?.value || d.leadFormId; }
            if (step === 2) { d.city = $('#ad-city', root).value; d.radiusKm = Number($('#ad-radius', root).value); d.ageMin = Number($('#ad-amin', root).value); d.ageMax = Number($('#ad-amax', root).value); d.dailyBudget = Number($('#ad-budget', root).value); d.housing = $('#ad-housing', root).checked; }
          };
          $$('[data-goal]', root).forEach((b) => b.addEventListener('click', async () => { grab(); d.goal = b.dataset.goal; if (d.goal === 'lead_form' && !forms.length) forms = (await api('GET', `${T()}/leadforms`).catch(() => ({ data: [] }))).data; paint(); }));
          $('#ad-file', root)?.addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; grab(); try { const r = await uploadFile(`${T()}/media`, f); d.mediaUrl = r.url; d.isVideo = r.isVideo; paint(); } catch (err) { toast('Upload failed', err.message, { kind: 'error' }); } });
          $('#ad-from-post', root)?.addEventListener('click', async () => { grab(); const posts = (await api('GET', `${T()}/posts`).catch(() => ({ data: [] }))).data.filter((p) => p.media[0]); if (!posts.length) return toast('No posts with media yet', '', { kind: 'info' }); const p = posts[0]; d.mediaUrl = p.media[0]; d.isVideo = /\.(mp4|mov)/i.test(p.media[0]); d.primary ||= p.caption; paint(); toast('Using your latest post', 'Change it by uploading another file.'); });
          $('#ad-ai', root)?.addEventListener('click', async (e) => { grab(); const brief = prompt('What are you promoting?', d.primary || ''); if (!brief) return; await busy(e.currentTarget, async () => { try { const r = (await api('POST', `${T()}/ai/write`, { kind: 'ad', brief })).result; d.headline = r.headline || d.headline; d.primary = r.primary || d.primary; d.description = r.description || ''; paint(); } catch (err) { toast('AI failed', err.message, { kind: 'error' }); } }); });
          $('#adw-back', root)?.addEventListener('click', () => { grab(); step--; paint(); });
          $('#adw-next', root)?.addEventListener('click', () => { grab(); if (step === 1 && (!d.mediaUrl || !d.primary)) return toast('Add media and ad text first', '', { kind: 'warn' }); if (step === 2 && !d.city) return toast('Enter the city / area', '', { kind: 'warn' }); step++; paint(); });
          $('#adw-launch', root)?.addEventListener('click', (e) => busy(e.currentTarget, async () => {
            try { await api('POST', `${T()}/ads`, d); toast('Ad launched 🚀', 'Meta reviews new ads (usually within an hour).', { timeout: 8000 }); close(); loadAds(false); }
            catch (err) { toast('Could not launch', errText(err), { kind: 'error', timeout: 12000 }); }
          }));
        };
        paint();
      },
    });
  }

  // ============================================================
  // CRM & bookings
  // ============================================================
  async function renderCrm() {
    const v = omni.crm.view;
    page().innerHTML = `<div class="page-inner">${head('CRM & Bookings', 'Every lead from WhatsApp, Instagram, Facebook and ads — one board.', tabsHtml('crm-tabs', [['board', 'Kanban board'], ['bookings', 'Bookings calendar']], v))}
      <div id="crm-body"><div class="skeleton" style="height:300px"></div></div></div>`;
    bindTabs('crm-tabs', (k) => { omni.crm.view = k; renderCrm().then(() => hydrateIcons(page())); });
    return v === 'board' ? crmBoard() : crmBookings();
  }
  async function crmBoard() {
    const body = $('#crm-body');
    let r; try { r = await api('GET', `${T()}/contacts`); } catch (err) { body.innerHTML = `<div class="banner red">${esc(err.message)}</div>`; return; }
    const cols = STAGES.map(([k, l, col]) => ({ k, l, col, items: r.data.filter((c) => c.stage === k) }));
    body.innerHTML = `<div class="row" style="margin-bottom:12px"><div class="search" style="width:min(280px,100%)">${icon('search', 'sm')}<input class="input" id="crm-search" placeholder="Search name, number, source" /></div><span class="spacer"></span><small class="muted">Drag cards between columns. Won / Qualified are sent to Meta (Conversions API) to optimise your ads.</small></div>
      <div class="kanban">${cols.map((c) => `<div class="kcol" data-stage="${c.k}"><div class="khead"><span class="dot ${c.col}"></span><strong>${esc(c.l)}</strong><span class="n">${c.items.length}</span></div><div class="kitems">${c.items.slice(0, 150).map((x) => `<div class="kcard" draggable="true" data-cid="${x._id}" data-q="${esc(`${x.name} ${x.waPhone || ''} ${x.source || ''}`.toLowerCase())}">
        <div class="row">${chBadge(x.sourceChannel === 'instagram' ? 'instagram' : ['facebook', 'leadgen'].includes(x.sourceChannel) ? 'facebook' : 'whatsapp')}<strong>${esc(x.name || (x.waPhone ? `+${x.waPhone}` : 'Unknown'))}</strong></div>
        <small class="muted">${esc(x.source || '')}</small>${x.assignedTo ? `<small>👤 ${esc(x.assignedTo)}</small>` : ''}${x.value ? `<small>💰 ${fmtMoney(x.value)}</small>` : ''}<small class="muted">${relTime(x.updatedAt)}</small></div>`).join('')}</div></div>`).join('')}</div>`;
    hydrateIcons(body);
    $('#crm-search').addEventListener('input', (e) => { const q = e.target.value.trim().toLowerCase(); $$('.kcard', body).forEach((k) => { k.hidden = q && !k.dataset.q.includes(q); }); });
    let dragId = null;
    $$('.kcard', body).forEach((k) => {
      k.addEventListener('dragstart', () => { dragId = k.dataset.cid; k.classList.add('dragging'); });
      k.addEventListener('dragend', () => k.classList.remove('dragging'));
      k.addEventListener('click', () => contactModal(r.data.find((x) => x._id === k.dataset.cid)));
    });
    $$('.kcol', body).forEach((col) => {
      col.addEventListener('dragover', (e) => { e.preventDefault(); col.classList.add('over'); });
      col.addEventListener('dragleave', () => col.classList.remove('over'));
      col.addEventListener('drop', async (e) => {
        e.preventDefault(); col.classList.remove('over'); if (!dragId) return;
        const stage = col.dataset.stage; const card = $(`[data-cid="${dragId}"]`, body); $('.kitems', col).prepend(card);
        try { const res = await api('PATCH', `${T()}/contacts/${dragId}`, { stage }); toast(`Moved to ${stageLabel(stage)}`, res.capi?.sent ? `Sent "${res.capi.sent}" to Meta` : ''); } catch (err) { toast('Could not move', err.message, { kind: 'error' }); crmBoard(); }
        dragId = null;
      });
    });
  }
  function contactModal(c) {
    modal(`<div class="card-head">${avatar(c.name, c._id)}<div><h2>${esc(c.name || 'Lead')}</h2><p>${esc(c.source || '')}</p></div></div>
      <div class="card-body stack" id="cm">${leadCardHtml(c)}
        <div class="grid-2"><label class="field"><span>Assigned to</span><input class="input" id="cm-assign" value="${esc(c.assignedTo || '')}" /></label><label class="field"><span>Deal value</span><input class="input" type="number" id="cm-value" value="${esc(c.value ?? '')}" /></label></div>
        <label class="field"><span>Notes</span><textarea class="input" id="cm-notes" rows="3">${esc(c.notes || '')}</textarea></label></div>
      <div class="modal-foot">${c.waPhone ? `<a class="btn" href="#/inbox/${esc(c.waPhone)}" data-close>${icon('chat')}WhatsApp chat</a>` : ''}<span class="spacer"></span><button class="btn" data-close>Close</button><button class="btn primary" id="cm-save">Save</button></div>`, {
      onMount: (root, close) => {
        bindStageButtons(root, () => { close(); crmBoard(); });
        $('#cm-save', root).addEventListener('click', async () => { try { await api('PATCH', `${T()}/contacts/${c._id}`, { assignedTo: $('#cm-assign', root).value, value: $('#cm-value', root).value, notes: $('#cm-notes', root).value }); toast('Saved'); close(); crmBoard(); } catch (err) { toast('Could not save', err.message, { kind: 'error' }); } });
      },
    });
  }
  async function crmBookings() {
    const body = $('#crm-body');
    const start = new Date(); start.setHours(0, 0, 0, 0);
    let r; try { r = await api('GET', `${T()}/bookings?from=${encodeURIComponent(new Date(start - 864e5).toISOString())}&to=${encodeURIComponent(new Date(+start + 14 * 864e5).toISOString())}`); } catch (err) { body.innerHTML = `<div class="banner red">${esc(err.message)}</div>`; return; }
    const rem = r.reminders || {};
    const days = [...Array(14)].map((_, i) => new Date(+start + i * 864e5));
    body.innerHTML = `<div class="overview-grid"><div class="card"><div class="card-head"><span class="section-icon amber">${icon('calendar')}</span><div><h2>Next 14 days</h2><p>Visits, appointments and demos booked by the AI</p></div></div>
      <div class="week">${days.map((d) => { const list = r.data.filter((l) => new Date(l.bookedAt).toDateString() === d.toDateString()); return `<div class="wday ${list.length ? '' : 'empty'}"><div class="wlabel"><strong>${esc(d.toLocaleDateString([], { weekday: 'short' }))}</strong><span>${d.getDate()} ${esc(d.toLocaleDateString([], { month: 'short' }))}</span></div><div class="wlist">${list.map((l) => `<a class="wbook" href="#/inbox/${esc(l.phone)}"><strong>${esc(new Date(l.bookedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</strong> ${esc(l.name || `+${l.phone}`)}</a>`).join('') || '<small class="muted">—</small>'}</div></div>`; }).join('')}</div></div>
      <form class="card" id="rem-form"><div class="card-head"><span class="section-icon">${icon('bell')}</span><div><h2>WhatsApp reminders</h2><p>Automatic reminder before each booking</p></div></div>
        <div class="card-body stack"><label class="switch"><input type="checkbox" name="on" ${rem.on ? 'checked' : ''}/><span class="track"></span>Send reminders</label>
          <label class="field"><span>Hours before</span><input class="input" type="number" name="hoursBefore" min="1" max="48" value="${esc(rem.hoursBefore || 2)}" /></label>
          <label class="field"><span>Message (chat open in the last 24 h)</span><textarea class="input" name="text" rows="3">${esc(rem.text || 'Hi {name}, a reminder of your visit with {business} at {time}. Reply here if you need to change it. 🙏')}</textarea></label>
          <div class="grid-2"><label class="field"><span>Template (chat closed)</span><input class="input" name="template" value="${esc(rem.template || '')}" placeholder="visit_reminder_v1" /></label><label class="field"><span>Language</span><input class="input" name="language" value="${esc(rem.language || 'en')}" /></label></div>
          <span class="hint">Template variables: {{1}} name, {{2}} time.</span>
          <div class="row"><span class="spacer"></span><button class="btn primary" type="submit">${icon('check')}Save</button></div></div></form></div>`;
    hydrateIcons(body);
    $('#rem-form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; try { await api('PUT', `${T()}/settings`, { reminders: { on: f.on.checked, hoursBefore: f.hoursBefore.value, text: f.text.value, template: f.template.value.trim(), language: f.language.value.trim() } }); toast('Reminders saved'); } catch (err) { toast('Could not save', err.message, { kind: 'error' }); } });
  }

  // ============================================================
  // Setup wizard (4 steps) + Meta connect
  // ============================================================
  async function renderSetup() {
    const s = await loadSummary(true) || { setup: {}, connection: null };
    const t = state.tenant; const p = t.profile || {}; const conn = s.connection;
    const step = (n, done, title, sub, inner) => `<div class="card setup-step ${done ? 'done' : ''}"><div class="card-head"><span class="step-num">${done ? '✓' : n}</span><div><h2>${title}</h2><p>${sub}</p></div></div><div class="card-body stack">${inner}</div></div>`;
    page().innerHTML = `<div class="page-inner">${head('Get started', 'Four steps and your business is live on WhatsApp, Instagram and Facebook.')}
      <div class="setup-progress">${['Business profile', 'Connect Meta', 'Train the AI', 'Billing'].map((l, i) => `<span class="${[s.setup.profile, s.setup.meta, s.setup.knowledge, s.setup.ads || s.setup.meta][i] ? 'on' : ''}">${i + 1}. ${l}</span>`).join('')}</div>
      ${step(1, s.setup.profile, 'Business profile', 'What the AI says about you on every channel', `<form id="sp-form" class="stack"><div class="grid-2"><label class="field"><span>Business name</span><input class="input" name="displayName" value="${esc(p.displayName || t.businessName)}" /></label>
          <label class="field"><span>Industry</span><select name="industry">${(state.templates.length ? state.templates : [{ key: t.industry, name: t.industry }]).map((x) => `<option value="${esc(x.key)}" ${x.key === t.industry ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label></div>
        <div class="grid-2"><label class="field"><span>City / address</span><input class="input" name="address" value="${esc(p.address || '')}" /></label><label class="field"><span>Working hours</span><input class="input" name="hours" value="${esc(p.hours || '')}" placeholder="Mon–Sat 10am–7pm" /></label></div>
        <label class="field"><span>About</span><textarea class="input" name="about" rows="2">${esc(p.about || '')}</textarea></label>
        <label class="field"><span>Services & prices</span><textarea class="input" name="services" rows="3">${esc(p.services || '')}</textarea></label>
        <div class="row"><a href="#/profile" class="small">More profile options →</a><span class="spacer"></span><button class="btn primary" type="submit">${icon('check')}Save profile</button></div></form>`)}
      ${step(2, s.setup.meta, 'Connect Meta accounts', 'Facebook Page, Instagram business account, WhatsApp Business account and Ad account — in one popup', connectHtml(conn, s))}
      ${step(3, s.setup.knowledge, 'Train the shared AI brain', 'Brochure, price list, address and FAQs — used on WhatsApp, Instagram and Facebook', `<p class="muted small" style="margin:0">${s.counts?.knowledge || 0} knowledge entries saved.</p><a class="btn" href="#/brain" style="width:max-content">${icon('book')}Open AI brain</a>`)}
      ${step(4, s.setup.ads, 'Billing check (you pay Meta directly)', 'We never charge for ads or messages', `<ul class="checklist"><li>Add a payment method (UPI / card) for <strong>ads</strong> in your Meta ad account</li><li>Add a payment method for <strong>WhatsApp</strong> conversations in the same Billing Hub</li><li>Click-to-WhatsApp ad chats are free for 72 hours</li></ul>
        <a class="btn primary" href="${esc(s.billingLinks?.hub || 'https://business.facebook.com/latest/billing_hub/payment_methods')}" target="_blank" rel="noopener" style="width:max-content">${icon('external')}Open Meta Billing Hub</a>`)}</div>`;
    hydrateIcons(page());
    $('#sp-form').addEventListener('submit', async (e) => {
      e.preventDefault(); const f = e.target;
      await busy($('button[type=submit]', f), async () => {
        try { BX.applyTenantPayload(await api('PATCH', `/tenants/${state.tenantId}`, { industry: f.industry.value, profile: { ...p, displayName: f.displayName.value, address: f.address.value, hours: f.hours.value, about: f.about.value, services: f.services.value } })); toast('Profile saved'); omni.summary = null; renderSetup(); }
        catch (err) { toast('Could not save', errText(err), { kind: 'error' }); }
      });
    });
    bindConnect();
  }
  function connectHtml(conn, s) {
    const rows = conn?.connected ? `<dl class="kv"><dt>Facebook Page</dt><dd>${conn.pageName ? `${esc(conn.pageName)} ${conn.webhooksOk ? '<span class="pill d-READ">webhooks on</span>' : '<span class="pill d-QUEUED">webhooks pending</span>'}` : '<span class="muted">Not picked</span>'}</dd>
      <dt>Instagram</dt><dd>${conn.igUsername ? `@${esc(conn.igUsername)}` : '<span class="muted">No IG business account on this Page</span>'}</dd>
      <dt>WhatsApp</dt><dd>${s.setup.whatsapp ? `<span class="pill d-READ">Connected</span> <code>${esc(state.tenant.phoneNumberId)}</code>` : '<span class="muted">Not connected</span>'}</dd>
      <dt>Ad account</dt><dd>${conn.adAccountName ? `${esc(conn.adAccountName)} <small class="muted">${esc(conn.adAccountId)}</small>` : '<span class="muted">Not picked</span>'}</dd>
      <dt>Conversions API</dt><dd>${conn.datasetId ? `<span class="pill d-READ">Dataset ${esc(conn.datasetId)}</span>` : '<button class="btn sm" type="button" id="mc-dataset">Create dataset</button>'}</dd></dl>` : '';
    return `${rows}<div class="row wrap"><button class="btn primary" type="button" id="mc-login">${icon('external')}${conn?.connected ? 'Reconnect' : 'Connect'} Meta accounts</button><button class="btn" type="button" id="mc-pick" ${conn?.connected ? '' : 'hidden'}>${icon('sliders')}Choose Page / ad account</button><button class="btn ghost" type="button" id="mc-redirect">${icon('external')}Popup blocked? Sign in on Facebook</button><button class="btn ghost" type="button" id="mc-token">${icon('key')}Paste an access token</button>${conn?.connected ? `<button class="btn ghost danger" type="button" id="mc-off">${icon('x')}Disconnect</button>` : ''}</div>
      <p class="hint" id="mc-hint">Opens Meta's official <strong>Facebook Login for Business</strong> popup (Embedded Signup). Pick your Page, Instagram, WhatsApp Business account and Ad account there.</p>`;
  }
  let fbSdk = null;
  function loadFbSdk(appId, version) {
    if (fbSdk) return fbSdk;
    fbSdk = new Promise((resolve, reject) => {
      window.fbAsyncInit = () => { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); resolve(window.FB); };
      const sc = document.createElement('script'); sc.src = 'https://connect.facebook.net/en_US/sdk.js'; sc.async = true; sc.crossOrigin = 'anonymous';
      sc.onerror = () => { fbSdk = null; reject(new Error('Could not load Facebook login. Check your connection / ad blocker.')); };
      document.head.appendChild(sc);
    });
    return fbSdk;
  }
  function bindConnect() {
    let esData = {};
    const onMsg = (e) => {
      if (!/(^|\.)facebook\.com$/.test(new URL(e.origin).hostname)) return;
      try { const d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; if (d?.type === 'WA_EMBEDDED_SIGNUP' && d.event?.startsWith('FINISH')) esData = { wabaId: d.data?.waba_id, phoneNumberId: d.data?.phone_number_id }; } catch { /* other messages */ }
    };
    window.addEventListener('message', onMsg);
    const finish = async (payload) => {
      try {
        const r = await api('POST', `${T()}/meta/connect`, payload);
        if (r.whatsapp && !r.whatsapp.ok) toast('WhatsApp not linked', r.whatsapp.error, { kind: 'warn', timeout: 9000 });
        else if (r.whatsapp?.ok) toast('WhatsApp number connected', 'Webhooks subscribed.');
        omni.summary = null;
        pickAssets(r);
      } catch (err) { toast('Meta connection failed', err.message, { kind: 'error', timeout: 9000 }); }
    };
    finishMetaReturn();
    $('#mc-redirect')?.addEventListener('click', async () => {
      try { location.href = (await api('GET', `${T()}/meta/oauth-url`)).url; } catch (err) { toast('Facebook Login is not available', err.message, { kind: 'warn' }); }
    });
    $('#mc-login')?.addEventListener('click', async (e) => {
      const cfg = await api('GET', `${T()}/meta/config`).catch(() => ({}));
      if (!cfg.appId || !cfg.configId) { toast('Facebook Login is not configured yet', 'The admin must set META_APP_ID and META_CONFIG_ID. You can paste an access token meanwhile.', { kind: 'warn', timeout: 9000 }); return; }
      await busy(e.currentTarget, async () => {
        try {
          const FB = await loadFbSdk(cfg.appId, cfg.version);
          FB.login((resp) => { const code = resp?.authResponse?.code; if (code) finish({ code, ...esData }); else toast('Login cancelled', '', { kind: 'info' }); },
            { config_id: cfg.configId, response_type: 'code', override_default_response_type: true, ...(cfg.waConfigId && cfg.waConfigId !== cfg.configId ? { extras: { setup: {}, featureType: '', sessionInfoVersion: '3' } } : {}) });
        } catch (err) { toast('Facebook login failed', err.message, { kind: 'error' }); }
      });
    });
    $('#mc-token')?.addEventListener('click', () => modal(`<div class="card-head"><span class="section-icon">${icon('key')}</span><div><h2>Paste a Meta access token</h2><p>A system-user token from Business Settings with pages, instagram, ads and whatsapp permissions</p></div></div>
      <form class="card-body stack" id="tok-form"><label class="field"><span>Access token</span><input class="input" name="t" type="password" autocomplete="off" required /></label>
        <div class="grid-2"><label class="field"><span>WABA ID (optional)</span><input class="input" name="w" /></label><label class="field"><span>Phone number ID (optional)</span><input class="input" name="p" /></label></div>
        <div class="modal-foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Connect</button></div></form>`, {
      onMount: (root, close) => $('#tok-form', root).addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; close(); await finish({ accessToken: f.t.value.trim(), wabaId: f.w.value.trim(), phoneNumberId: f.p.value.trim() }); }),
    }));
    $('#mc-pick')?.addEventListener('click', async () => { try { pickAssets(await api('POST', `${T()}/meta/connect`, { reuse: true })); } catch (err) { toast('Could not list accounts', err.message, { kind: 'error' }); } });
    $('#mc-dataset')?.addEventListener('click', async (e) => busy(e.currentTarget, async () => { try { await api('POST', `${T()}/meta/dataset`); toast('Conversions API dataset ready'); renderSetup(); } catch (err) { toast('Could not create dataset', err.message, { kind: 'error' }); } }));
    $('#mc-off')?.addEventListener('click', async () => { if (!confirm('Disconnect Facebook, Instagram and Ads from this app?')) return; await api('DELETE', `${T()}/meta`); omni.summary = null; renderSetup(); });
  }
  function pickAssets(r) {
    const cur = omni.summary?.connection || {};
    modal(`<div class="card-head"><span class="section-icon">${icon('sliders')}</span><div><h2>Choose your accounts</h2><p>Used for Instagram, Facebook and Ads</p></div></div>
      <form class="card-body stack" id="pick-form">${(r.warnings || []).map((w) => `<div class="banner amber">${icon('alert')}<div>${esc(w)}</div></div>`).join('')}
        <label class="field"><span>Facebook Page (+ its Instagram account)</span><select name="page"><option value="">—</option>${(r.pages || []).map((p) => `<option value="${esc(p.id)}" ${p.id === cur.pageId || r.pages.length === 1 ? 'selected' : ''}>${esc(p.name)}${p.ig ? ` · @${esc(p.ig.username)}` : ' · (no Instagram)'}</option>`).join('')}</select></label>
        <label class="field"><span>Ad account</span><select name="ad"><option value="">—</option>${(r.adAccounts || []).map((a) => `<option value="${esc(a.id)}" ${a.id === cur.adAccountId || r.adAccounts.length === 1 ? 'selected' : ''}>${esc(a.name)} (${esc(a.currency)})</option>`).join('')}</select></label>
        <div class="modal-foot"><button class="btn" type="button" data-close>Later</button><button class="btn primary" type="submit">Save</button></div></form>`, {
      onMount: (root, close) => $('#pick-form', root).addEventListener('submit', async (e) => {
        e.preventDefault(); const f = e.target;
        try { await api('POST', `${T()}/meta/select`, { pageId: f.page.value || undefined, adAccountId: f.ad.value || undefined }); toast('Meta accounts connected', 'Webhooks subscribed for comments, DMs and lead forms.'); close(); omni.summary = null; if (state.route.page === 'setup') renderSetup(); }
        catch (err) { toast('Could not save', err.message, { kind: 'error' }); }
      }),
    });
  }

  // ============================================================
  // AI brain (shared knowledge)
  // ============================================================
  async function renderBrain() {
    page().innerHTML = `<div class="page-inner">${head('AI brain', 'Upload once — Llama 3.3 uses the same facts on WhatsApp, Instagram and Facebook.')}
      <div class="overview-grid"><div class="card"><div class="card-head"><span class="section-icon indigo">${icon('book')}</span><div><h2>Knowledge</h2><p>What the AI knows about your business</p></div></div><div id="kb-list"></div></div>
        <div class="stack"><div class="card card-pad stack"><div class="row"><span class="section-icon">${icon('file')}</span><h2>Brochure / price list PDF</h2></div><p class="muted small" style="margin:0">The text is read from the PDF (no scanned images).</p><label class="btn" style="width:max-content">${icon('upload')}Upload PDF<input type="file" id="kb-pdf" accept="application/pdf" hidden /></label></div>
          <form class="card" id="kb-form"><div class="card-head"><span class="section-icon amber">${icon('plus')}</span><div><h2>Add text</h2><p>FAQs, offers, address, directions</p></div></div><div class="card-body stack">
            <div class="grid-2"><label class="field"><span>Title</span><input class="input" name="title" required placeholder="Top 10 FAQs" /></label><label class="field"><span>Type</span><select name="kind"><option value="faq">FAQ</option><option value="price">Price list</option><option value="text">Other</option></select></label></div>
            <label class="field"><span>Text</span><textarea class="input" name="body" rows="8" required placeholder="Q: Do you offer home loans?\nA: Yes, with SBI and HDFC tie-ups…"></textarea></label>
            <div class="row"><span class="spacer"></span><button class="btn primary" type="submit">${icon('check')}Save</button></div></div></form></div></div></div>`;
    hydrateIcons(page());
    const load = async () => {
      const r = await api('GET', `${T()}/knowledge`).catch(() => ({ data: [] }));
      $('#kb-list').innerHTML = r.data.length ? r.data.map((k) => `<div class="kb-row"><span class="pill plain">${esc(k.kind)}</span><div class="grow"><strong>${esc(k.title)}</strong><small class="muted">${esc(k.preview.slice(0, 160))}… · ${Math.round(k.size / 100) / 10}k chars</small></div><button class="btn sm ghost" data-kdel="${k._id}">${icon('trash', 'sm')}</button></div>`).join('') : '<div class="empty"><p>Nothing yet. Upload your brochure and add your top FAQs.</p></div>';
      hydrateIcons($('#kb-list'));
      $$('[data-kdel]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Delete this entry?')) return; await api('DELETE', `${T()}/knowledge/${b.dataset.kdel}`); load(); }));
    };
    load();
    $('#kb-pdf').addEventListener('change', async (e) => { const f = e.target.files[0]; if (!f) return; toast('Reading PDF…', f.name, { kind: 'info' }); try { const r = await uploadFile(`${T()}/knowledge/pdf`, f); toast('PDF added', `${r.chars.toLocaleString()} characters learnt`); load(); } catch (err) { toast('Could not read PDF', err.message, { kind: 'error', timeout: 9000 }); } e.target.value = ''; });
    $('#kb-form').addEventListener('submit', async (e) => { e.preventDefault(); const f = e.target; try { await api('POST', `${T()}/knowledge`, { title: f.title.value, kind: f.kind.value, body: f.body.value }); f.reset(); toast('Saved'); load(); } catch (err) { toast('Could not save', err.message, { kind: 'error' }); } });
  }

  // ============================================================
  // Admin: website sign-ups
  // ============================================================
  async function renderSignups() {
    page().innerHTML = `<div class="page-inner">${head('Sign-ups', 'Businesses that registered on the website. Approve to create their account and sign-in key.')}<div class="card"><div class="table-wrap" id="su-list"><div style="padding:16px"><div class="skeleton" style="height:120px"></div></div></div></div></div>`;
    const r = await api('GET', '/signups').catch((err) => ({ data: [], error: err.message }));
    $('#su-list').innerHTML = r.data.length ? `<table class="table"><thead><tr><th>Business</th><th>Industry</th><th>City</th><th>Contact</th><th>When</th><th></th></tr></thead><tbody>${r.data.map((s) => `<tr><td><strong>${esc(s.businessName)}</strong><br><small class="muted">${esc((s.languages || []).join(', '))}</small></td><td>${esc(s.industry)}</td><td>${esc(s.city || '—')}</td><td>+${esc(s.phone)}<br><small>${esc(s.email || '')}</small></td><td>${relTime(s.createdAt)}</td>
      <td>${s.status === 'waiting' ? `<button class="btn sm primary" data-ok="${s._id}">Approve</button> <button class="btn sm ghost" data-no="${s._id}">Reject</button>` : `<span class="pill ${s.status === 'approved' ? 'd-READ' : 'd-FAILED'}">${esc(s.status)}</span>`}</td></tr>`).join('')}</tbody></table>` : `<div class="empty"><p>${esc(r.error || 'No sign-ups yet.')}</p></div>`;
    $$('[data-ok]').forEach((b) => b.addEventListener('click', async () => { try { const x = await api('POST', `/signups/${b.dataset.ok}/approve`); BX.showKey(`Sign-in key for ${x.tenant.businessName}`, x.apiKey); BX.loadTenants?.(); renderSignups(); } catch (err) { toast('Could not approve', err.message, { kind: 'error' }); } }));
    $$('[data-no]').forEach((b) => b.addEventListener('click', async () => { if (!confirm('Reject this sign-up?')) return; await api('POST', `/signups/${b.dataset.no}/reject`); renderSignups(); }));
  }

  // ============================================================
  // Public sign-up (login screen)
  // ============================================================
  function showSignup() {
    modal(`<div class="card-head"><span class="section-icon">${icon('building')}</span><div><h2>Create your business account</h2><p>WhatsApp + Instagram + Facebook + Ads in one app</p></div></div>
      <form class="card-body stack" id="su-form"><label class="field"><span>Business name</span><input class="input" name="businessName" required maxlength="120" /></label>
        <div class="grid-2"><label class="field"><span>Industry</span><select name="industry"><option value="realestate">Real estate</option><option value="coaching">Coaching / education</option><option value="clinic">Clinic / healthcare</option><option value="interiors">Interiors</option><option value="ecommerce">E-commerce / shop</option><option value="general">Other</option></select></label>
          <label class="field"><span>City</span><input class="input" name="city" placeholder="Hyderabad" /></label></div>
        <div class="grid-2"><label class="field"><span>Phone (WhatsApp)</span><input class="input" name="phone" required inputmode="tel" placeholder="+91 98xxxxxxx" /></label><label class="field"><span>Email</span><input class="input" name="email" type="email" /></label></div>
        <div class="field"><span>Languages your customers use</span><div class="row wrap">${['English', 'Telugu', 'Hindi', 'Tamil', 'Kannada'].map((l, i) => `<label class="switch"><input type="checkbox" name="lang" value="${l}" ${i < 2 ? 'checked' : ''}/><span class="track"></span>${l}</label>`).join('')}</div></div>
        <input name="website" tabindex="-1" autocomplete="off" style="position:absolute;left:-9999px" aria-hidden="true" />
        <p class="form-error" id="su-err"></p>
        <div class="modal-foot"><button class="btn" type="button" data-close>Cancel</button><button class="btn primary" type="submit">Create account</button></div></form>`, {
      onMount: (root, close) => $('#su-form', root).addEventListener('submit', async (e) => {
        e.preventDefault(); const f = e.target;
        const res = await fetch('/auth/signup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ businessName: f.businessName.value, industry: f.industry.value, city: f.city.value, phone: f.phone.value, email: f.email.value, website: f.website.value, languages: $$('[name=lang]:checked', f).map((x) => x.value) }) });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) { $('#su-err', root).textContent = data.error || 'Could not sign up.'; return; }
        close(); toast('Account requested 🎉', data.message, { timeout: 9000 });
      }),
    });
  }
  $('#signup-btn')?.addEventListener('click', showSignup);
  // Facebook redirect sign-in (used when the popup is blocked): finish the connection after coming back.
  const metaReturn = (() => { const q = new URLSearchParams(location.search); const st = q.get('state') || ''; return q.get('code') && st.startsWith('meta:') ? { code: q.get('code'), tid: st.slice(5) } : null; })();
  const metaResult = new URLSearchParams(location.search).get('meta');
  if (metaResult) { history.replaceState(null, '', `${location.pathname}#/setup`); setTimeout(() => (metaResult === 'connected' ? toast('Meta accounts connected', 'Choose or check your Page and ad account in Setup.') : toast('Meta connection not finished', decodeURIComponent(metaResult), { kind: 'warn', timeout: 9000 })), 1500); }
  async function finishMetaReturn() {
    if (!metaReturn || metaReturn.done || state.tenantId !== metaReturn.tid) return;
    metaReturn.done = true;
    history.replaceState(null, '', `${location.pathname}#/setup`);
    try { const r = await api('POST', `/omni/${metaReturn.tid}/meta/connect`, { code: metaReturn.code, redirectUri: `${location.origin}/` }); omni.summary = null; pickAssets(r); }
    catch (err) { toast('Meta connection failed', err.message, { kind: 'error', timeout: 9000 }); }
  }

  // ============================================================
  // Home hub: WhatsApp · Instagram · Facebook cards → live side panel
  // ============================================================
  const hub = { open: null, data: {}, chat: null };
  const CH_ICON = {
    whatsapp: '<svg viewBox="0 0 24 24" class="ch-svg"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2zm5.3 14.1c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-3.9-4.7-4.1-.1-.2-1.1-1.5-1.1-2.9s.7-2 1-2.3c.2-.3.5-.3.7-.3h.5c.2 0 .4 0 .6.5l.8 2c.1.2.1.3 0 .5l-.3.5-.4.4c-.1.1-.3.3-.1.6.2.3.8 1.3 1.7 2.1 1.2 1 2.1 1.3 2.4 1.5.3.1.5.1.6-.1l.9-1c.2-.3.4-.2.6-.1l1.9.9c.3.1.5.2.5.3.1.2.1.8-.1 1.4z"/></svg>',
    instagram: '<svg viewBox="0 0 24 24" class="ch-svg"><path fill="currentColor" d="M12 7.3A4.7 4.7 0 1 0 16.7 12 4.7 4.7 0 0 0 12 7.3zm0 7.7a3 3 0 1 1 3-3 3 3 0 0 1-3 3zm6-7.9a1.1 1.1 0 1 1-1.1-1.1A1.1 1.1 0 0 1 18 7.1zM21.9 8.2a5.4 5.4 0 0 0-1.5-3.9 5.4 5.4 0 0 0-3.9-1.5C15 2.7 9 2.7 7.5 2.8a5.4 5.4 0 0 0-3.9 1.5A5.4 5.4 0 0 0 2.1 8.2C2 9.7 2 14.3 2.1 15.8a5.4 5.4 0 0 0 1.5 3.9 5.4 5.4 0 0 0 3.9 1.5c1.5.1 7.5.1 9 0a5.4 5.4 0 0 0 3.9-1.5 5.4 5.4 0 0 0 1.5-3.9c.1-1.5.1-6.1 0-7.6zM19.8 18a3 3 0 0 1-1.7 1.7c-1.2.5-4 .4-6.1.4s-4.9.1-6.1-.4A3 3 0 0 1 4.2 18c-.5-1.2-.4-4-.4-6s-.1-4.9.4-6.1A3 3 0 0 1 5.9 4.2C7.1 3.7 9.9 3.8 12 3.8s4.9-.1 6.1.4a3 3 0 0 1 1.7 1.7c.5 1.2.4 4 .4 6.1s.1 4.9-.4 6z"/></svg>',
    facebook: '<svg viewBox="0 0 24 24" class="ch-svg"><path fill="currentColor" d="M22 12a10 10 0 1 0-11.6 9.9v-7H7.9V12h2.5V9.8c0-2.5 1.5-3.9 3.8-3.9 1.1 0 2.2.2 2.2.2v2.5h-1.3c-1.2 0-1.6.8-1.6 1.6V12h2.8l-.4 2.9h-2.3v7A10 10 0 0 0 22 12z"/></svg>',
  };
  async function hubLoad(ch) {
    const s = await loadSummary(true);
    if (ch === 'whatsapp') {
      const r = await api('GET', `/chats/${state.tenantId}?limit=30`).catch(() => ({ data: [], unreadChats: 0 }));
      return { connected: !!s?.setup?.whatsapp, unread: r.unreadChats || 0, items: (r.data || []).map((l) => ({ id: l.phone, name: l.name || `+${l.phone}`, preview: l.lastMessagePreview, at: l.lastMessageAt, unread: l.unreadCount, ai: !l.botPaused })) };
    }
    const r = await api('GET', `${T()}/threads?channel=${ch}`).catch(() => ({ data: [] }));
    const items = (r.data || []).map((t) => ({ id: t._id, name: t.name || 'Customer', preview: t.lastPreview, at: t.lastMessageAt, unread: t.unread, ai: !t.aiPaused, source: t.source }));
    return { connected: ch === 'instagram' ? !!s?.connection?.igUserId : !!s?.connection?.pageId, unread: items.filter((x) => x.unread).length, items };
  }
  async function renderHub() {
    const s = await loadSummary(true);
    const conn = s?.connection || {};
    page().innerHTML = `<div class="page-inner">
      <div class="page-head"><div><h1>${esc(state.tenant.profile?.displayName || state.tenant.businessName)}</h1><p>Your three channels, live. Tap one to open it in the side panel.</p></div><span class="spacer"></span><a class="btn" href="#/setup">${icon('sparkle')}Setup</a></div>
      <div class="hub-cards">${['whatsapp', 'instagram', 'facebook'].map((ch) => `<button type="button" class="hub-card hub-${ch}" data-ch="${ch}">
        <span class="hub-top">${CH_ICON[ch]}<span class="hub-name">${esc(CH[ch].label)}</span><span class="hub-dot" id="hub-dot-${ch}"></span></span>
        <span class="hub-sub" id="hub-sub-${ch}">${ch === 'whatsapp' ? (s?.setup?.whatsapp ? 'Connected' : 'Not connected') : ch === 'instagram' ? (conn.igUsername ? `@${esc(conn.igUsername)}` : 'Not connected') : (conn.pageName ? esc(conn.pageName) : 'Not connected')}</span>
        <span class="hub-stats"><span><b id="hub-unread-${ch}">–</b><small>unread</small></span><span><b id="hub-chats-${ch}">–</b><small>chats</small></span></span>
        <span class="hub-last" id="hub-last-${ch}">Loading…</span><span class="hub-open">Open live ›</span></button>`).join('')}</div>
      <div class="kpis hub-kpis">${[['New leads', s?.counts?.stages?.new || 0], ['Qualified', s?.counts?.stages?.qualified || 0], ['Booked', s?.counts?.stages?.booked || 0], ['Won', s?.counts?.stages?.won || 0], ['Scheduled posts', s?.counts?.scheduledPosts || 0]].map(([l, v]) => `<div class="card kpi"><span class="label">${esc(l)}</span><span class="value">${v}</span></div>`).join('')}</div>
      <div class="grid-3 omni-links"><a class="card card-pad link-card" href="#/home"><span class="section-icon">${icon('layers')}</span><div><strong>Omni-Inbox</strong><small>All chats in one list</small></div></a><a class="card card-pad link-card" href="#/ads"><span class="section-icon amber">${icon('megaphone')}</span><div><strong>Ads Hub</strong><small>${s?.counts?.activeAds || 0} active ads</small></div></a><a class="card card-pad link-card" href="#/crm"><span class="section-icon indigo">${icon('flag')}</span><div><strong>CRM & Bookings</strong><small>Kanban + calendar</small></div></a></div></div>
      <aside class="hub-panel" id="hub-panel" aria-hidden="true"></aside><div class="hub-scrim" id="hub-scrim"></div>`;
    hydrateIcons(page());
    $$('.hub-card').forEach((b) => b.addEventListener('click', () => openPanel(b.dataset.ch)));
    $('#hub-scrim').addEventListener('click', closePanel);
    await Promise.all(['whatsapp', 'instagram', 'facebook'].map(async (ch) => { hub.data[ch] = await hubLoad(ch); paintHubCard(ch); }));
    if (hub.open) openPanel(hub.open);
  }
  function paintHubCard(ch) {
    const d = hub.data[ch]; if (!d || !$(`#hub-unread-${ch}`)) return;
    $(`#hub-unread-${ch}`).textContent = d.unread; $(`#hub-chats-${ch}`).textContent = d.items.length;
    const last = d.items[0]; $(`#hub-last-${ch}`).textContent = last ? `${last.name}: ${last.preview || ''}`.slice(0, 70) : (d.connected ? 'No messages yet' : 'Connect in Setup');
    $(`#hub-dot-${ch}`).className = `hub-dot ${d.connected ? 'on' : ''}`;
  }
  function closePanel() { hub.open = null; hub.chat = null; $('#hub-panel')?.classList.remove('open'); $('#hub-scrim')?.classList.remove('open'); }
  async function openPanel(ch) {
    hub.open = ch; hub.chat = null;
    const el = $('#hub-panel'); if (!el) return;
    el.classList.add('open'); $('#hub-scrim').classList.add('open'); el.setAttribute('aria-hidden', 'false');
    el.className = `hub-panel open hp-${ch}`;
    hub.data[ch] ||= await hubLoad(ch);
    paintPanel();
  }
  function paintPanel() {
    const ch = hub.open; const el = $('#hub-panel'); const d = hub.data[ch]; if (!ch || !el || !d) return;
    if (hub.chat) return paintPanelChat();
    const full = { whatsapp: '#/inbox', instagram: '#/instagram', facebook: '#/facebook' }[ch];
    el.innerHTML = `<div class="hp-head">${CH_ICON[ch]}<div class="grow"><strong>${esc(CH[ch].label)}</strong><small>${d.connected ? '<span class="hub-dot on"></span> Live' : 'Not connected'}</small></div><a class="btn sm" href="${full}">Full screen</a><button class="btn icon ghost" id="hp-close" aria-label="Close">${icon('x')}</button></div>
      ${d.connected ? '' : `<div class="hp-pad">${notConnected(ch === 'whatsapp' ? 'WhatsApp number' : ch === 'instagram' ? 'Instagram business account' : 'Facebook Page')}</div>`}
      <div class="hp-quick">${ch === 'whatsapp' ? `<a href="#/broadcast">${icon('megaphone', 'sm')}Broadcast</a><a href="#/whatsapp">${icon('template', 'sm')}Templates</a><a href="#/flow">${icon('layers', 'sm')}Booking flow</a>` : ch === 'instagram' ? `<a href="#/instagram">${icon('reply', 'sm')}Comment-to-DM</a><a href="#/content">${icon('calendar', 'sm')}Schedule Reel</a><a href="#/ads">${icon('megaphone', 'sm')}Ads</a>` : `<a href="#/facebook">${icon('list', 'sm')}Lead forms</a><a href="#/content">${icon('calendar', 'sm')}Schedule post</a><a href="#/ads">${icon('megaphone', 'sm')}Ads</a>`}</div>
      <div class="hp-list">${d.items.length ? d.items.map((x) => `<button type="button" class="oi-item" data-id="${esc(x.id)}"><span class="oi-av">${avatar(x.name, x.id)}</span><span class="oi-main"><span class="row"><strong>${esc(x.name)}</strong><span class="spacer"></span><small class="muted">${esc(shortWhen(x.at))}</small></span><span class="row"><small class="muted oi-prev">${esc(x.preview || '')}</small><span class="spacer"></span>${x.unread ? `<span class="badge">${x.unread}</span>` : ''}</span><span class="row"><span class="pill ${x.ai ? 'd-READ' : 'd-QUEUED'}">${x.ai ? 'AI Active' : 'Human'}</span>${x.source ? `<small class="muted">${esc(x.source)}</small>` : ''}</span></span></button>`).join('') : '<div class="empty"><p>No conversations yet. New messages appear here instantly.</p></div>'}</div>`;
    hydrateIcons(el);
    $('#hp-close').addEventListener('click', closePanel);
    $$('.hp-list .oi-item', el).forEach((b) => b.addEventListener('click', () => openPanelChat(b.dataset.id)));
  }
  async function openPanelChat(id) {
    const ch = hub.open;
    try {
      if (ch === 'whatsapp') {
        const r = await api('GET', `/chats/${state.tenantId}/${id}/messages?limit=60`);
        hub.chat = { id, name: r.lead?.name || `+${id}`, open: r.lead?.lastInboundAt && Date.now() - new Date(r.lead.lastInboundAt) < 24 * 3600e3, messages: (r.data || []).map((m) => ({ _id: m._id, direction: m.direction, sentBy: m.sentBy, text: m.text || (m.meta?.label || `[${m.type}]`), createdAt: m.createdAt })) };
        api('POST', `/chats/${state.tenantId}/${id}/read`).catch(() => {});
      } else {
        const r = await api('GET', `${T()}/threads/${id}/messages`);
        hub.chat = { id, name: r.thread.name || 'Customer', open: r.thread.lastInboundAt && Date.now() - new Date(r.thread.lastInboundAt) < 24 * 3600e3, messages: r.messages };
      }
      const it = hub.data[ch]?.items.find((x) => x.id === id); if (it) { it.unread = 0; paintHubCard(ch); }
      paintPanelChat();
    } catch (err) { toast('Could not open chat', err.message, { kind: 'error' }); }
  }
  function paintPanelChat() {
    const ch = hub.open; const c = hub.chat; const el = $('#hub-panel'); if (!el || !c) return;
    el.innerHTML = `<div class="hp-head"><button class="btn icon ghost" id="hp-back" aria-label="Back">${icon('back')}</button>${avatar(c.name, c.id)}<div class="grow"><strong>${esc(c.name)}</strong><small>${chBadge(ch)} ${esc(CH[ch].label)}</small></div><a class="btn sm" href="${ch === 'whatsapp' ? `#/inbox/${esc(c.id)}` : `#/home/${esc(c.id)}`}">Full chat</a><button class="btn icon ghost" id="hp-close" aria-label="Close">${icon('x')}</button></div>
      <div class="messages oi-messages hp-msgs" id="hp-msgs">${c.messages.map((m) => `<div class="msg ${m.direction === 'in' ? 'in' : 'out'}"><div class="bubble">${esc(m.text)}<span class="meta">${esc(m.sentBy === 'ai' ? 'AI · ' : m.sentBy === 'bot' ? 'Bot · ' : m.direction === 'out' ? 'You · ' : '')}${esc(new Date(m.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</span></div></div>`).join('')}</div>
      <div class="composer hp-composer">${c.open ? `<textarea class="input" id="hp-text" rows="1" placeholder="Reply (pauses the AI for this chat)"></textarea><button class="btn primary" id="hp-send">${icon('send')}</button>` : `<div class="composer-note">${icon('clock', 'sm')} 24-hour reply window is closed.</div>`}</div>`;
    hydrateIcons(el);
    const m = $('#hp-msgs'); m.scrollTop = m.scrollHeight;
    $('#hp-back').addEventListener('click', () => { hub.chat = null; paintPanel(); });
    $('#hp-close').addEventListener('click', closePanel);
    $('#hp-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#hp-send').click(); } });
    $('#hp-send')?.addEventListener('click', async (e) => {
      const ta = $('#hp-text'); const text = ta.value.trim(); if (!text) return;
      await busy(e.currentTarget, async () => {
        try {
          if (ch === 'whatsapp') await api('POST', `/chats/${state.tenantId}/${c.id}/messages`, { text });
          else await api('POST', `${T()}/threads/${c.id}/messages`, { text });
          ta.value = '';
          if (ch !== 'whatsapp') return; // social replies arrive through the live event
        } catch (err) { toast('Not sent', err.message, { kind: 'error' }); }
      });
    });
  }
  /** Live events → hub cards and the open panel. */
  function hubLive(event, data) {
    if (state.route.page !== 'hub') return;
    if (event === 'message:new' && data?.message) {
      const msg = data.message; const d = hub.data.whatsapp; if (!d) return;
      const lead = data.lead || {};
      const it = { id: msg.phone, name: lead.name || `+${msg.phone}`, preview: msg.text || '', at: msg.createdAt, unread: lead.unreadCount ?? 0, ai: !lead.botPaused };
      d.items = [it, ...d.items.filter((x) => x.id !== msg.phone)]; d.unread = d.items.filter((x) => x.unread).length;
      paintHubCard('whatsapp'); flashCard('whatsapp');
      if (hub.open === 'whatsapp') { if (hub.chat?.id === msg.phone) { hub.chat.messages.push({ _id: msg._id, direction: msg.direction, sentBy: msg.sentBy, text: msg.text || `[${msg.type}]`, createdAt: msg.createdAt }); if (msg.direction === 'in') hub.chat.open = true; paintPanelChat(); } else if (!hub.chat) paintPanel(); }
    } else if (event === 'social:message' && data?.thread) {
      const t = data.thread; const ch = t.channel; const d = hub.data[ch]; if (!d) return;
      const it = { id: t._id, name: t.name || 'Customer', preview: t.lastPreview, at: t.lastMessageAt, unread: t.unread, ai: !t.aiPaused, source: t.source };
      d.items = [it, ...d.items.filter((x) => x.id !== t._id)]; d.unread = d.items.filter((x) => x.unread).length;
      paintHubCard(ch); flashCard(ch);
      if (hub.open === ch) { if (hub.chat?.id === t._id) { if (!hub.chat.messages.some((m) => m._id === data.message._id)) hub.chat.messages.push(data.message); if (data.message.direction === 'in') hub.chat.open = true; paintPanelChat(); } else if (!hub.chat) paintPanel(); }
    }
  }
  const flashCard = (ch) => { const c = $(`.hub-${ch}`); if (!c) return; c.classList.remove('flash'); void c.offsetWidth; c.classList.add('flash'); };

  // ============================================================
  // Live updates
  // ============================================================
  function onLive(event, data) {
    hubLive(event, data);
    if (event === 'social:message' && data?.thread) {
      if (state.route.page === 'home') {
        const ib = omni.inbox; const t = data.thread;
        const item = { key: t._id, channel: t.channel, name: t.name || 'Customer', preview: t.lastPreview, at: t.lastMessageAt, unread: ib.active === t._id ? 0 : t.unread, ai: !t.aiPaused, source: t.source, hot: t.hot };
        ib.items = [item, ...ib.items.filter((x) => x.key !== t._id)]; paintInboxList();
        if (ib.active === t._id && ib.messages && !ib.messages.some((m) => m._id === data.message._id)) { ib.messages.push(data.message); ib.thread = t; paintConv(); }
      }
      if (data.message?.direction === 'in' && document.visibilityState !== 'visible') { /* push handled by server for WhatsApp */ }
      if (data.message?.direction === 'in' && state.route.page !== 'home') toast(`${CH[data.thread.channel]?.label}: ${data.thread.name || 'New message'}`, data.message.text?.slice(0, 80), { kind: 'chat', onClick: () => { location.hash = `#/home/${data.thread._id}`; } });
    } else if (event === 'social:thread' && state.route.page === 'home') { const it = omni.inbox.items.find((x) => x.key === data.thread?._id); if (it) { it.ai = !data.thread.aiPaused; it.hot = data.thread.hot; paintInboxList(); } }
    else if (event === 'billing:alert') { omni.summary = null; paintBilling(); }
    else if (event === 'post:update' && state.route.page === 'content') renderContent();
    else if (event === 'contact:update' && state.route.page === 'home' && omni.inbox.contact?._id === data.contact?._id) { omni.inbox.contact = data.contact; paintCard(); }
  }

  return {
    pages: {
      hub: { title: 'Home', icon: 'home', render: renderHub },
      home:{ title: 'Omni-Inbox', icon: 'layers', render: renderOmniInbox, flush: true },
      whatsapp: { title: 'WhatsApp', icon: 'chat', render: renderWhatsApp },
      instagram: { title: 'Instagram', icon: 'image', render: renderInstagram },
      facebook: { title: 'Facebook', icon: 'users', render: renderFacebook },
      content: { title: 'Content scheduler', icon: 'calendar', render: renderContent },
      ads: { title: 'Ads Hub', icon: 'megaphone', render: renderAds },
      crm: { title: 'CRM & Bookings', icon: 'flag', render: renderCrm },
      setup: { title: 'Get started', icon: 'sparkle', render: renderSetup },
      brain: { title: 'AI brain', icon: 'book', render: renderBrain },
      signups: { title: 'Sign-ups', icon: 'user', render: renderSignups, admin: true },
    },
    nav: { grow: ['home', 'whatsapp', 'instagram', 'facebook', 'content', 'ads', 'crm'], setup: ['setup', 'brain'], admin: ['signups'] },
    onLive, decorateDetails, afterRoute: paintBilling, showSignup,
    resetTenant: () => { omni.summary = null; omni.inbox = { filter: 'all', search: '', active: null, items: [] }; },
  };
};
