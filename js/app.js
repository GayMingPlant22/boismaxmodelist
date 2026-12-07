(() => {
'use strict';
const cfg = window.SITE_CONFIG || {};
const configured = cfg.SUPABASE_URL && !String(cfg.SUPABASE_URL).includes('YOUR_');
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => (/^(https?:\/\/|images\/)/i.test(u || '') ? u : '');
const LIST = { median: 'Median List', absolute: 'Absolute List' };
const app = $('#app');

const S = {
  user: null, profile: null,
  settings: { site_name: 'Max Mode List', main_cutoff: 75, extended_cutoff: 150 },
  modes: [], packs: [], packModes: [], changelog: [], titles: [], userTitles: [], completions: [], profiles: [],
  adminTab: 'modes', editMode: null, editPack: null, clDraft: null
};
let sb;

/* ---------------- helpers ---------------- */
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 3500);
}
const isAdmin = () => S.profile?.role === 'admin';
const isMember = () => ['member', 'admin'].includes(S.profile?.role);
const fmtDate = d => new Date(d).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const modesFor = l => S.modes.filter(m => m.list === l).sort((a, b) => a.position - b.position);
const titleById = id => S.titles.find(t => t.id === id);
const titlesOf = uid => S.userTitles.filter(x => x.user_id === uid).map(x => titleById(x.title_id)).filter(Boolean);
const titleBadges = uid => titlesOf(uid).map(t => `<span class="badge" style="background:${esc(/^#[0-9a-f]{3,8}$/i.test(t.color) ? t.color : '#ffd166')}" title="${esc(t.description)}">${esc(t.name)}</span>`).join('');
const thumb = (u, cls = '') => safeUrl(u) ? `<img class="thumb ${cls}" src="${esc(safeUrl(u))}" alt="" loading="lazy">` : `<div class="thumb ph ${cls}">No image</div>`;
const avatar = p => p?.avatar_url ? `<img src="${esc(safeUrl(p.avatar_url))}" alt="">` : '';
const rngBar = n => `<span class="rng" title="RNG ${n}/10"><span style="width:${n * 10}%"></span></span> ${n}/10`;

/* ---------------- data ---------------- */
async function loadProfile() {
  S.profile = null;
  if (!S.user) return;
  const { data } = await sb.from('profiles').select('*').eq('id', S.user.id).maybeSingle();
  S.profile = data;
}
async function loadData() {
  const q = (t, o) => { let r = sb.from(t).select('*'); if (o) r = r.order(o.c, { ascending: o.asc ?? true }); return r; };
  const [s, m, p, pm, c, t, ut, co, pr] = await Promise.all([
    sb.from('site_settings').select('*').eq('id', 1).maybeSingle(),
    q('maxmodes', { c: 'position' }), q('packs', { c: 'created_at' }), q('pack_modes'),
    q('changelog', { c: 'created_at', asc: false }), q('titles', { c: 'name' }), q('user_titles'),
    q('completions', { c: 'created_at', asc: false }), q('profiles', { c: 'created_at' })
  ]);
  if (s.data) S.settings = s.data;
  S.modes = m.data || []; S.packs = p.data || []; S.packModes = pm.data || [];
  S.changelog = c.data || []; S.titles = t.data || []; S.userTitles = ut.data || [];
  S.completions = co.data || []; S.profiles = pr.data || [];
  const err = [s, m, p, pm, c, t, ut, co, pr].find(r => r.error);
  if (err) toast('Data error: ' + err.error.message);
}
async function refresh() { await loadData(); render(); }
async function run(promise, okMsg) {
  const { error } = await promise;
  if (error) { toast('Error: ' + error.message); return false; }
  if (okMsg) toast(okMsg);
  return true;
}

/* ---------------- scoring ---------------- */
function computeBoard(kind) {
  const modeById = Object.fromEntries(S.modes.map(m => [m.id, m]));
  const users = {};
  const get = id => (users[id] ||= { id, med: 0, abs: 0, bonus: 0, cm: 0, ca: 0, set: new Set(), packs: 0 });
  S.completions.filter(c => c.status === 'approved').forEach(c => {
    const m = modeById[c.mode_id]; if (!m) return;
    const u = get(c.user_id); u.set.add(m.id);
    if (m.list === 'median') { u.med += m.skill_points; u.cm++; } else { u.abs += m.skill_points; u.ca++; }
  });
  Object.values(users).forEach(u => S.packs.forEach(p => {
    const ids = S.packModes.filter(x => x.pack_id === p.id).map(x => x.mode_id);
    if (ids.length && ids.every(i => u.set.has(i))) {
      u.packs++;
      if (p.list === 'median') u.med += p.reward_points; else if (p.list === 'absolute') u.abs += p.reward_points; else u.bonus += p.reward_points;
    }
  }));
  return Object.values(users).map(u => {
    const pts = kind === 'median' ? u.med : kind === 'absolute' ? u.abs : u.med + u.abs + u.bonus;
    const cnt = kind === 'median' ? u.cm : kind === 'absolute' ? u.ca : u.cm + u.ca;
    return { ...u, pts, cnt, profile: S.profiles.find(p => p.id === u.id) };
  }).filter(u => u.pts > 0 && u.profile).sort((a, b) => b.pts - a.pts);
}
function packProgress(p, uid) {
  const ids = S.packModes.filter(x => x.pack_id === p.id).map(x => x.mode_id);
  const done = new Set(S.completions.filter(c => c.user_id === uid && c.status === 'approved').map(c => c.mode_id));
  return { ids, done, n: ids.filter(i => done.has(i)).length };
}

/* ---------------- welcome popup ---------------- */
function updateModal() {
  const m = $('#modal'); let seen = false;
  try { seen = !!sessionStorage.getItem('welcomed'); } catch (_) {}
  const show = !S.user && !seen;
  m.hidden = !show;
  if (!show) { m.innerHTML = ''; return; }
  if (m.innerHTML) return;
  m.innerHTML = `<div class="modal"><div class="emoji">🎮</div><h2>Welcome to ${esc(S.settings.site_name || 'the list')}</h2>
  <p class="muted">Log in with Discord to submit completions and climb the leaderboards. New accounts join a waiting list until an admin whitelists them.</p>
  <button class="discord big" data-act="discord">Login with Discord</button>
  <button class="skip" data-act="closewelcome">Continue browsing</button></div>`;
}

/* ---------------- router ---------------- */
function route() {
  const h = location.hash.replace(/^#\/?/, '') || 'median';
  const [page, arg] = h.split('/');
  return { page, arg };
}
function render() {
  const { page, arg } = route();
  $('#siteName').textContent = S.settings.site_name || 'Max Mode List';
  document.title = S.settings.site_name || 'Max Mode List';
  const lg = $('#logo'); lg.hidden = !safeUrl(S.settings.logo_url); if (!lg.hidden) lg.src = safeUrl(S.settings.logo_url);
  $('#footTag').textContent = S.settings.tagline || '';
  if (S.profile?.role === 'pending' && !['waiting', 'settings'].includes(page)) { location.hash = '#/waiting'; return; }
  const links = [['median', 'Median List'], ['absolute', 'Absolute List'], ['leaderboard', 'Leaderboards'], ['packs', 'Packs'], ['changelog', 'Changelog'], ['about', 'About']];
  $('#nav').innerHTML = links.map(([k, n]) => `<a href="#/${k}" class="${page === k ? 'on' : ''}">${n}</a>`).join('');
  $('#account').innerHTML = S.user
    ? `${avatar(S.profile)}<a href="#/player/${esc(S.user.id)}">${esc(S.profile?.username || 'Me')}</a><a class="navlink" href="#/settings">Settings</a>${isAdmin() ? '<a class="btn small" href="#/admin">Admin</a>' : ''}<button class="ghost small" data-act="logout">Log out</button>`
    : `<button class="discord small" data-act="discord">Login with Discord</button>`;
  updateModal();
  const pages = { median: () => listPage('median'), absolute: () => listPage('absolute'), leaderboard: () => boardPage(arg), packs: packsPage, changelog: () => changelogPage(arg), about: aboutPage, player: () => playerPage(arg), waiting: waitingPage, settings: settingsPage, 'admin-login': settingsPage, admin: adminPage };
  (pages[page] || (() => listPage('median')))();
}

/* ---------------- public pages ---------------- */
function modeRow(m) {
  const { main_cutoff: mc, extended_cutoff: ec } = S.settings;
  const mine = S.completions.find(c => c.mode_id === m.id && c.user_id === S.user?.id);
  const cnt = S.completions.filter(c => c.mode_id === m.id && c.status === 'approved').length;
  let div = '';
  if (m.position === 1) div = `<div class="divider">Main List (Top ${mc})</div>`;
  else if (m.position === mc + 1) div = `<div class="divider">Extended List (Top ${ec})</div>`;
  else if (m.position === ec + 1) div = `<div class="divider">Legacy List</div>`;
  const submit = !S.user ? '<p class="muted">Log in with Discord to submit completions.</p>'
    : !isMember() ? '<p class="muted">Your account must be whitelisted to submit.</p>'
    : mine ? `<p>Your submission: <span class="badge st-${esc(mine.status)}">${esc(mine.status)}</span></p>`
    : `<form data-form="submit" data-mode="${esc(m.id)}" class="inline"><input name="proof" type="url" placeholder="Proof video URL" required style="width:300px"><button>Submit completion</button></form>`;
  return `${div}<div class="row ${m.position <= 3 ? 'top' + m.position : ''}" data-act="toggle" data-id="${esc(m.id)}">
    <div class="rank">#${m.position}</div>${thumb(m.thumbnail_url)}
    <div class="info"><div class="name">${esc(m.name)}</div><div class="muted">by ${esc(m.creator || 'Unknown')} · ${cnt} completion${cnt === 1 ? '' : 's'}</div></div>
    <div class="stats"><div><span class="pts">${m.skill_points}</span> skill pts</div><div>RNG ${rngBar(m.rng)}</div></div></div>
    <div class="detail" id="d-${esc(m.id)}" hidden>
      ${m.description ? `<p>${esc(m.description)}</p>` : ''}
      ${safeUrl(m.video_url) ? `<p><a href="${esc(safeUrl(m.video_url))}" target="_blank" rel="noopener noreferrer">Watch video ↗</a></p>` : ''}
      ${submit}</div>`;
}
function listPage(list) {
  const ms = modesFor(list);
  app.innerHTML = `<div class="pagehead"><h1>${LIST[list]}</h1><p>${list === 'median' ? 'Skill-weighted max modes.' : 'The absolute hardest max modes.'} Skill points show difficulty; RNG (0–10) shows how luck-dependent a mode is.</p></div>` +
    (ms.length ? ms.map(modeRow).join('') : '<p class="muted">No modes on this list yet.</p>');
}
function boardPage(kind) {
  kind = ['median', 'absolute'].includes(kind) ? kind : 'combined';
  const rows = computeBoard(kind);
  const tab = (k, n) => `<a href="#/leaderboard/${k}" class="${kind === k ? 'on' : ''}">${n}</a>`;
  app.innerHTML = `<div class="pagehead"><h1>Leaderboards</h1><p>Points from approved completions and pack rewards.</p></div><div class="tabs">${tab('combined', 'Combined')}${tab('median', 'Median List')}${tab('absolute', 'Absolute List')}</div>
  <div class="card"><table><tr><th>#</th><th>Player</th><th>Modes</th><th>Packs</th><th>Points</th></tr>
  ${rows.map((u, i) => `<tr><td class="lb-rank">${i + 1}</td><td><a class="who" href="#/player/${esc(u.id)}">${avatar(u.profile)}${esc(u.profile.username)}</a>${titleBadges(u.id)}</td><td>${u.cnt}</td><td>${u.packs}</td><td class="pts">${u.pts}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No approved completions yet.</td></tr>'}</table></div>`;
}
function packsPage() {
  app.innerHTML = `<div class="pagehead"><h1>Packs</h1><p>Complete every mode in a pack to earn its reward.</p></div>` + (S.packs.map(p => {
    const pr = S.user ? packProgress(p, S.user.id) : { ids: S.packModes.filter(x => x.pack_id === p.id).map(x => x.mode_id), done: new Set(), n: 0 };
    const total = pr.ids.length, full = total > 0 && pr.n === total;
    return `<div class="card pack">${thumb(p.thumbnail_url)}<div style="flex:1"><h2>${esc(p.name)} ${full ? '<span class="badge st-approved">Complete</span>' : ''}</h2>
      <p>${esc(p.description)}</p>
      <p><b>Reward:</b> ${esc(p.reward || '—')}${p.reward_points ? ` <span class="pts">(+${p.reward_points} pts${p.list === 'both' ? ', combined board' : ', ' + LIST[p.list]})</span>` : ''}</p>
      ${S.user ? `<div class="prog"><span style="width:${total ? pr.n / total * 100 : 0}%"></span></div><div class="muted">${pr.n}/${total} completed</div>` : ''}
      <ul>${pr.ids.map(id => { const m = S.modes.find(x => x.id === id); return m ? `<li>${pr.done.has(id) ? '✅' : '⬜'} ${esc(m.name)} <span class="muted">(${LIST[m.list]} #${m.position})</span></li>` : ''; }).join('')}</ul></div></div>`;
  }).join('') || '<p class="muted">No packs yet.</p>');
}
function changelogPage(f) {
  f = ['median', 'absolute'].includes(f) ? f : 'all';
  const tab = (k, n) => `<a href="#/changelog/${k}" class="${f === k ? 'on' : ''}">${n}</a>`;
  const items = S.changelog.filter(c => f === 'all' || c.list === f);
  app.innerHTML = `<div class="pagehead"><h1>Changelog</h1><p>Every change to the lists.</p></div><div class="tabs">${tab('all', 'All')}${tab('median', 'Median List')}${tab('absolute', 'Absolute List')}</div>` +
    (items.map(c => `<div class="cl ${esc(c.list)}"><div class="when">${fmtDate(c.created_at)} · ${LIST[c.list]}</div>${esc(c.body)}</div>`).join('') || '<p class="muted">No changes logged yet.</p>');
}
function aboutPage() {
  app.innerHTML = `<h1>About</h1><div class="card"><p style="white-space:pre-wrap">${esc(S.settings.about)}</p>
  ${safeUrl(S.settings.discord_invite) ? `<p><a class="btn" href="${esc(safeUrl(S.settings.discord_invite))}" target="_blank" rel="noopener noreferrer">Join the Discord</a></p>` : ''}</div>`;
}
function playerPage(id) {
  const p = S.profiles.find(x => x.id === id);
  if (!p) { app.innerHTML = '<p class="muted">Player not found.</p>'; return; }
  const row = computeBoard('combined').find(u => u.id === id);
  const mine = S.completions.filter(c => c.user_id === id && (c.status === 'approved' || id === S.user?.id));
  app.innerHTML = `<div class="card"><div class="who"><h1>${avatar(p)} ${esc(p.username)}</h1>${titleBadges(id)}</div>
  <p><span class="pts">${row?.pts || 0}</span> total points · ${row?.cnt || 0} modes · ${row?.packs || 0} packs</p></div>
  <h2>Completions</h2>` + (mine.map(c => { const m = S.modes.find(x => x.id === c.mode_id); return m ? `<div class="cl ${esc(m.list)}">${esc(m.name)} <span class="muted">(${LIST[m.list]} #${m.position}, ${m.skill_points} pts)</span> <span class="badge st-${esc(c.status)}">${esc(c.status)}</span> <a href="${esc(safeUrl(c.proof_url))}" target="_blank" rel="noopener noreferrer">proof ↗</a></div>` : ''; }).join('') || '<p class="muted">None yet.</p>');
}
function waitingPage() {
  if (!S.user) { location.hash = '#/median'; return; }
  if (isMember()) { location.hash = '#/median'; return; }
  app.innerHTML = `<div class="hero card"><h1>You're on the waiting list ⏳</h1>
  <p>Thanks for logging in${S.profile ? ', <b>' + esc(S.profile.username) + '</b>' : ''}! An admin needs to whitelist your account before you can submit completions.</p>
  <p class="muted">Check back later — this page will let you through once you're approved.</p>
  <button class="ghost" data-act="recheck">Check again</button> <button class="ghost" data-act="logout">Log out</button></div>`;
}
function settingsPage() {
  if (!S.user) {
    app.innerHTML = `<div class="card hero"><h1>Settings</h1><p class="muted">Log in with Discord to open your settings.</p><p><button class="discord" data-act="discord">Login with Discord</button></p></div>`;
    return;
  }
  const status = { pending: 'Waiting for whitelist', member: 'Whitelisted player', admin: 'Admin' }[S.profile?.role] || 'Unknown';
  let adminCard;
  if (isAdmin()) {
    adminCard = `<div class="card"><h2>Admin</h2><p>You're signed in as an admin.</p><p><a class="btn" href="#/admin">Open admin panel</a></p></div>`;
  } else {
    adminCard = `<div class="card"><h2>Admin login</h2><p class="muted">Admins only. Enter the admin email and password.</p>
    <form data-form="adminlogin"><label>Email</label><input name="email" type="email" required autocomplete="username">
    <label>Password</label><input name="password" type="password" required autocomplete="current-password">
    <p><button>Log in as admin</button></p></form></div>`;
  }
  app.innerHTML = `<div class="pagehead"><h1>Settings</h1><p>Your account and admin access.</p></div>
  <div class="card"><h2>Account</h2><div class="who">${avatar(S.profile)}<b>${esc(S.profile?.username || 'Player')}</b>${titleBadges(S.user.id)}</div>
  <p class="muted">Status: ${esc(status)}</p></div>${adminCard}`;
}

/* ---------------- admin ---------------- */
function adminPage() {
  if (!isAdmin()) { app.innerHTML = '<div class="card center"><h1>Admins only</h1><p><a href="#/settings">Go to Settings</a></p></div>'; return; }
  const tabs = [['modes', 'Modes'], ['submissions', 'Submissions'], ['packs', 'Packs'], ['changelog', 'Changelog'], ['users', 'Users'], ['titles', 'Titles'], ['settings', 'Site']];
  const pend = S.completions.filter(c => c.status === 'pending').length, wait = S.profiles.filter(p => p.role === 'pending').length;
  const body = { modes: adminModes, submissions: adminSubs, packs: adminPacks, changelog: adminChangelog, users: adminUsers, titles: adminTitles, settings: adminSettings }[S.adminTab]();
  app.innerHTML = `<h1>Admin</h1><div class="admintabs">${tabs.map(([k, n]) => `<button class="${S.adminTab === k ? '' : 'ghost'} small" data-act="atab" data-tab="${k}">${n}${k === 'submissions' && pend ? ` (${pend})` : ''}${k === 'users' && wait ? ` (${wait})` : ''}</button>`).join('')}</div>${body}`;
}
const modeOptions = sel => S.modes.slice().sort((a, b) => a.list.localeCompare(b.list) || a.position - b.position).map(m => `<option value="${esc(m.id)}" ${sel === m.id ? 'selected' : ''}>${LIST[m.list][0]}#${m.position} ${esc(m.name)}</option>`).join('');

function adminModes() {
  const e = S.editMode || {};
  const rows = ['median', 'absolute'].map(l => `<h3>${LIST[l]}</h3><table><tr><th>#</th><th>Name</th><th>Skill</th><th>RNG</th><th>Move to #</th><th></th></tr>` +
    modesFor(l).map(m => `<tr><td>${m.position}</td><td>${esc(m.name)}</td><td>${m.skill_points}</td><td>${m.rng}</td>
    <td class="inline"><input type="number" min="1" value="${m.position}" id="mv-${esc(m.id)}"><button class="small" data-act="move" data-id="${esc(m.id)}">Go</button></td>
    <td><button class="ghost small" data-act="swap" data-id="${esc(m.id)}">Swap…</button> <button class="ghost small" data-act="editmode" data-id="${esc(m.id)}">Edit</button> <button class="danger small" data-act="delmode" data-id="${esc(m.id)}">Delete</button></td></tr>`).join('') + '</table>').join('');
  return `<div class="card"><h2>${e.id ? 'Edit mode' : 'Add mode'}</h2><form data-form="mode">
  <div class="grid2"><div><label>Name</label><input name="name" required value="${esc(e.name)}"></div>
  <div><label>Creator</label><input name="creator" value="${esc(e.creator)}"></div>
  <div><label>List</label><select name="list" ${e.id ? 'disabled' : ''}><option value="median" ${e.list === 'median' ? 'selected' : ''}>Median List</option><option value="absolute" ${e.list === 'absolute' ? 'selected' : ''}>Absolute List</option></select></div>
  <div><label>Position (# — blank = bottom)</label><input name="position" type="number" min="1" value="${e.id ? e.position : ''}"></div>
  <div><label>Skill points (difficulty)</label><input name="skill_points" type="number" min="0" required value="${e.skill_points ?? ''}"></div>
  <div><label>RNG (0–10)</label><input name="rng" type="number" min="0" max="10" required value="${e.rng ?? 0}"></div>
  <div><label>Thumbnail URL (or images/yourfile.png)</label><input name="thumbnail_url" value="${esc(e.thumbnail_url)}"></div>
  <div><label>Video URL</label><input name="video_url" value="${esc(e.video_url)}"></div></div>
  <label>Description</label><textarea name="description">${esc(e.description)}</textarea>
  <p><button>${e.id ? 'Save changes' : 'Add mode'}</button> ${e.id ? '<button type="button" class="ghost" data-act="canceledit">Cancel</button>' : ''}</p></form></div>
  <div class="card">${rows}</div>`;
}
function adminSubs() {
  const pend = S.completions.filter(c => c.status === 'pending');
  return `<div class="card"><h2>Pending submissions</h2><table><tr><th>Player</th><th>Mode</th><th>Proof</th><th></th></tr>` + (pend.map(c => {
    const p = S.profiles.find(x => x.id === c.user_id), m = S.modes.find(x => x.id === c.mode_id);
    return `<tr><td>${esc(p?.username)}</td><td>${esc(m?.name)}</td><td><a href="${esc(safeUrl(c.proof_url))}" target="_blank" rel="noopener noreferrer">proof ↗</a></td>
    <td><button class="good small" data-act="approvesub" data-id="${esc(c.id)}">Approve</button> <button class="danger small" data-act="rejectsub" data-id="${esc(c.id)}">Reject</button></td></tr>`;
  }).join('') || '<tr><td colspan="4" class="muted">Nothing pending.</td></tr>') + '</table></div>';
}
function adminPacks() {
  const e = S.editPack || {}; const sel = new Set(S.packModes.filter(x => x.pack_id === e.id).map(x => x.mode_id));
  return `<div class="card"><h2>${e.id ? 'Edit pack' : 'Add pack'}</h2><form data-form="pack">
  <div class="grid2"><div><label>Name</label><input name="name" required value="${esc(e.name)}"></div>
  <div><label>Reward (text, e.g. a title or role)</label><input name="reward" value="${esc(e.reward)}"></div>
  <div><label>Reward points</label><input name="reward_points" type="number" min="0" value="${e.reward_points ?? 0}"></div>
  <div><label>Reward applies to</label><select name="list">${['both', 'median', 'absolute'].map(v => `<option value="${v}" ${e.list === v ? 'selected' : ''}>${v === 'both' ? 'Combined board only' : LIST[v]}</option>`).join('')}</select></div>
  <div><label>Thumbnail URL</label><input name="thumbnail_url" value="${esc(e.thumbnail_url)}"></div></div>
  <label>Description</label><textarea name="description">${esc(e.description)}</textarea>
  <label>Modes in this pack (Ctrl/Cmd-click for multiple)</label>
  <select name="modes" multiple size="10">${S.modes.slice().sort((a, b) => a.list.localeCompare(b.list) || a.position - b.position).map(m => `<option value="${esc(m.id)}" ${sel.has(m.id) ? 'selected' : ''}>${LIST[m.list][0]}#${m.position} ${esc(m.name)}</option>`).join('')}</select>
  <p><button>${e.id ? 'Save pack' : 'Add pack'}</button> ${e.id ? '<button type="button" class="ghost" data-act="cancelpack">Cancel</button>' : ''}</p></form></div>
  <div class="card"><h2>Packs</h2><table>${S.packs.map(p => `<tr><td>${esc(p.name)}</td><td class="muted">${S.packModes.filter(x => x.pack_id === p.id).length} modes</td><td><button class="ghost small" data-act="editpack" data-id="${esc(p.id)}">Edit</button> <button class="danger small" data-act="delpack" data-id="${esc(p.id)}">Delete</button></td></tr>`).join('') || '<tr><td class="muted">None yet.</td></tr>'}</table></div>`;
}
function adminChangelog() {
  const d = S.clDraft || { list: 'median', type: 'placed' };
  const o = (v, t, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${t}</option>`;
  return `<div class="card"><h2>Add changelog entry</h2>
  <datalist id="dl">${S.modes.map(m => `<option value="${esc(m.name)}">`).join('')}</datalist>
  <form data-form="changelog">
  <div class="grid2"><div><label>List</label><select name="list">${o('median', 'Median List', d.list)}${o('absolute', 'Absolute List', d.list)}</select></div>
  <div><label>Type</label><select name="type">${o('placed', 'Placed (new mode)', d.type)}${o('moved', 'Moved', d.type)}${o('swapped', 'Swapped', d.type)}</select></div>
  <div><label>Mode X</label><input name="x" list="dl" value="${esc(d.x)}"></div>
  <div><label>New position #</label><input name="pos" type="number" min="1"></div>
  <div><label>Above (Y — mode directly below X)</label><input name="y" list="dl"></div>
  <div><label>Below (Z — mode directly above X)</label><input name="z" list="dl"></div>
  <div><label>Pushed out of Main List (W)</label><input name="w" list="dl"></div>
  <div><label>Pushed out of Extended List (U)</label><input name="u" list="dl"></div>
  <div><label>Swapped with (Y, for swaps)</label><input name="swap" list="dl"></div>
  <div><label>Date (optional, defaults to now)</label><input name="date" type="date"></div></div>
  <p><button type="button" class="ghost" data-act="clfill">Auto-fill from current list</button> <button type="button" class="ghost" data-act="clgen">Generate text</button></p>
  <label>Entry text (editable — write anything you like)</label><textarea name="body" required></textarea>
  <p><button>Post entry</button></p></form></div>
  <div class="card"><h2>Recent entries</h2>${S.changelog.slice(0, 30).map(c => `<div class="cl ${esc(c.list)}"><div class="when">${fmtDate(c.created_at)} · ${LIST[c.list]}</div>${esc(c.body)} <button class="danger small" data-act="delcl" data-id="${esc(c.id)}">Delete</button></div>`).join('') || '<p class="muted">None yet.</p>'}</div>`;
}
function genChangelog(v) {
  const { main_cutoff: mc, extended_cutoff: ec } = S.settings;
  if (v.type === 'swapped') return `${v.x} has been swapped with ${v.swap || v.y}, with ${v.x} now sitting above ${v.swap || v.y}.`;
  const verb = v.type === 'moved' ? 'moved' : 'placed';
  const nb = [v.y && `above ${v.y}`, v.z && `below ${v.z}`].filter(Boolean).join(' and ');
  let t = `${v.x} has been ${verb} at #${v.pos}`.replace('moved at', 'moved to');
  if (nb) t += `, ${nb}`;
  const push = [v.w && `${v.w} out of the Main List (Top ${mc})`, v.u && `${v.u} out of the Extended List (Top ${ec})`].filter(Boolean);
  if (push.length) t += ` (pushing ${push.join(' and ')})`;
  return t + '.';
}
function adminUsers() {
  const order = { pending: 0, member: 1, admin: 2 };
  const list = S.profiles.slice().sort((a, b) => order[a.role] - order[b.role]);
  return `<div class="card"><h2>Users & waiting list</h2><table><tr><th>User</th><th>Status</th><th>Titles</th><th></th></tr>` + list.map(p => `<tr>
    <td><span class="who">${avatar(p)}${esc(p.username)}</span></td><td><span class="badge ${p.role === 'pending' ? 'st-pending' : 'st-approved'}">${esc(p.role)}</span></td>
    <td>${titlesOf(p.id).map(t => `<span class="badge" style="background:${esc(t.color)}">${esc(t.name)} <a href="#" data-act="rmtitle" data-uid="${esc(p.id)}" data-tid="${esc(t.id)}" style="color:#000">✕</a></span>`).join('')}
      ${S.titles.length ? `<select id="ti-${esc(p.id)}" style="width:auto"><option value="">+ title</option>${S.titles.map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select> <button class="ghost small" data-act="givetitle" data-uid="${esc(p.id)}">Give</button>` : ''}</td>
    <td>${p.role === 'pending' ? `<button class="good small" data-act="approve" data-id="${esc(p.id)}">Whitelist</button>` : p.role === 'member' ? `<button class="danger small" data-act="revoke" data-id="${esc(p.id)}">Revoke</button>` : ''}</td></tr>`).join('') + '</table></div>';
}
function adminTitles() {
  return `<div class="card"><h2>Add title</h2><form data-form="title"><div class="grid2">
  <div><label>Name</label><input name="name" required></div><div><label>Colour</label><input name="color" type="color" value="#ffd166"></div></div>
  <label>Description</label><input name="description"><p><button>Add title</button></p></form></div>
  <div class="card"><h2>Titles</h2>${S.titles.map(t => `<p><span class="badge" style="background:${esc(t.color)}">${esc(t.name)}</span> <span class="muted">${esc(t.description)}</span> <button class="danger small" data-act="deltitle" data-id="${esc(t.id)}">Delete</button></p>`).join('') || '<p class="muted">None yet.</p>'}
  <p class="muted">Assign titles to players from the Users tab.</p></div>`;
}
function adminSettings() {
  const s = S.settings;
  return `<div class="card"><h2>Site settings</h2><form data-form="settings"><div class="grid2">
  <div><label>Site name</label><input name="site_name" value="${esc(s.site_name)}"></div>
  <div><label>Tagline</label><input name="tagline" value="${esc(s.tagline)}"></div>
  <div><label>Logo URL</label><input name="logo_url" value="${esc(s.logo_url)}"></div>
  <div><label>Discord invite URL</label><input name="discord_invite" value="${esc(s.discord_invite)}"></div>
  <div><label>Main List cutoff (Top …)</label><input name="main_cutoff" type="number" min="1" value="${s.main_cutoff}"></div>
  <div><label>Extended List cutoff (Top …)</label><input name="extended_cutoff" type="number" min="1" value="${s.extended_cutoff}"></div></div>
  <label>About text</label><textarea name="about">${esc(s.about)}</textarea><p><button>Save</button></p></form></div>`;
}

/* ---------------- events ---------------- */
const val = (f, n) => (f.elements[n]?.value || '').trim();
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  if (act === 'toggle') { const d = document.getElementById('d-' + id); if (d) d.hidden = !d.hidden; return; }
  if (el.tagName === 'A') e.preventDefault();
  if (el.closest('.detail')) return;
  const A = {
    discord: () => sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: location.origin + location.pathname } }),
    closewelcome: () => { try { sessionStorage.setItem('welcomed', '1'); } catch (_) {} updateModal(); },
    logout: async () => { await sb.auth.signOut(); S.user = null; S.profile = null; location.hash = '#/median'; await refresh(); },
    recheck: async () => { await loadProfile(); await loadData(); render(); },
    atab: () => { S.adminTab = el.dataset.tab; render(); },
    move: async () => { const n = +$('#mv-' + id).value; const m = S.modes.find(x => x.id === id); if (await run(sb.rpc('move_mode', { p_id: id, p_pos: n }), 'Moved')) { S.clDraft = { list: m.list, type: 'moved', x: m.name }; await refresh(); } },
    swap: async () => { const m = S.modes.find(x => x.id === id); const n = +prompt(`Swap "${m.name}" with the mode at position # (same list):`); if (!n) return; const o = modesFor(m.list).find(x => x.position === n); if (!o) return toast('No mode at that position'); if (await run(sb.rpc('swap_modes', { p_a: id, p_b: o.id }), 'Swapped')) { S.clDraft = { list: m.list, type: 'swapped', x: m.name }; await refresh(); } },
    editmode: () => { S.editMode = S.modes.find(x => x.id === id); render(); scrollTo(0, 0); },
    canceledit: () => { S.editMode = null; render(); },
    delmode: async () => { if (confirm('Delete this mode? Completions of it are removed too.') && await run(sb.rpc('remove_mode', { p_id: id }), 'Deleted')) await refresh(); },
    approvesub: async () => { if (await run(sb.from('completions').update({ status: 'approved' }).eq('id', id), 'Approved')) await refresh(); },
    rejectsub: async () => { if (await run(sb.from('completions').delete().eq('id', id), 'Rejected')) await refresh(); },
    editpack: () => { S.editPack = S.packs.find(x => x.id === id); render(); scrollTo(0, 0); },
    cancelpack: () => { S.editPack = null; render(); },
    delpack: async () => { if (confirm('Delete this pack?') && await run(sb.from('packs').delete().eq('id', id), 'Deleted')) await refresh(); },
    delcl: async () => { if (await run(sb.from('changelog').delete().eq('id', id), 'Deleted')) await refresh(); },
    approve: async () => { if (await run(sb.from('profiles').update({ role: 'member' }).eq('id', id), 'Whitelisted')) await refresh(); },
    revoke: async () => { if (confirm('Move this user back to the waiting list?') && await run(sb.from('profiles').update({ role: 'pending' }).eq('id', id), 'Revoked')) await refresh(); },
    givetitle: async () => { const tid = $('#ti-' + el.dataset.uid).value; if (tid && await run(sb.from('user_titles').insert({ user_id: el.dataset.uid, title_id: tid }), 'Title given')) await refresh(); },
    rmtitle: async () => { if (await run(sb.from('user_titles').delete().eq('user_id', el.dataset.uid).eq('title_id', el.dataset.tid), 'Title removed')) await refresh(); },
    deltitle: async () => { if (confirm('Delete this title for everyone?') && await run(sb.from('titles').delete().eq('id', id), 'Deleted')) await refresh(); },
    clgen: () => { const f = el.closest('form'); f.elements.body.value = genChangelog(Object.fromEntries(new FormData(f))); },
    clfill: () => {
      const f = el.closest('form'), list = f.elements.list.value, { main_cutoff: mc, extended_cutoff: ec } = S.settings;
      const ms = modesFor(list), x = ms.find(m => m.name.toLowerCase() === val(f, 'x').toLowerCase());
      if (!x) return toast('Type the exact name of mode X first');
      const at = n => ms.find(m => m.position === n)?.name || '';
      f.elements.pos.value = x.position; f.elements.y.value = at(x.position + 1); f.elements.z.value = at(x.position - 1);
      f.elements.w.value = f.elements.type.value === 'placed' && x.position <= mc ? at(mc + 1) : '';
      f.elements.u.value = f.elements.type.value === 'placed' && x.position <= ec ? at(ec + 1) : '';
      f.elements.body.value = genChangelog(Object.fromEntries(new FormData(f)));
    }
  };
  if (A[act]) await A[act]();
});

document.addEventListener('submit', async e => {
  const f = e.target, kind = f.dataset.form; if (!kind) return;
  e.preventDefault();
  if (kind === 'adminlogin') {
    const { error } = await sb.auth.signInWithPassword({ email: val(f, 'email'), password: f.elements.password.value });
    if (error) return toast('Login failed: ' + error.message);
    const { data } = await sb.auth.getUser(); S.user = data.user; await loadProfile();
    if (!isAdmin()) { await sb.auth.signOut(); S.user = null; S.profile = null; return toast('That account is not an admin'); }
    await loadData(); location.hash = '#/admin'; render(); return;
  }
  if (kind === 'submit') {
    const proof = val(f, 'proof'); if (!safeUrl(proof)) return toast('Enter a valid http(s) link');
    if (await run(sb.from('completions').insert({ user_id: S.user.id, mode_id: f.dataset.mode, proof_url: proof }), 'Submitted for review')) await refresh();
    return;
  }
  if (!isAdmin()) return toast('Admins only');
  const d = Object.fromEntries(new FormData(f));
  if (kind === 'mode') {
    const ed = S.editMode;
    const row = { name: d.name.trim(), creator: d.creator || null, skill_points: +d.skill_points || 0, rng: Math.min(10, Math.max(0, +d.rng || 0)), thumbnail_url: d.thumbnail_url || null, video_url: d.video_url || null, description: d.description || null };
    let list = ed?.list || d.list, mid = ed?.id;
    if (ed) { if (!await run(sb.from('maxmodes').update(row).eq('id', ed.id))) return; }
    else {
      row.list = list; row.position = S.modes.filter(m => m.list === list).length + 1;
      const { data, error } = await sb.from('maxmodes').insert(row).select().single();
      if (error) return toast('Error: ' + error.message); mid = data.id;
    }
    if (d.position && (!ed || +d.position !== ed.position)) { if (!await run(sb.rpc('move_mode', { p_id: mid, p_pos: +d.position }))) return; }
    S.clDraft = { list, type: ed ? 'moved' : 'placed', x: row.name }; S.editMode = null;
    toast(ed ? 'Saved' : 'Mode added — log it in the Changelog tab'); await refresh(); return;
  }
  if (kind === 'pack') {
    const ids = [...f.elements.modes.selectedOptions].map(o => o.value);
    const row = { name: d.name.trim(), description: d.description || null, reward: d.reward || null, reward_points: +d.reward_points || 0, list: d.list, thumbnail_url: d.thumbnail_url || null };
    let pid = S.editPack?.id;
    if (pid) { if (!await run(sb.from('packs').update(row).eq('id', pid))) return; await sb.from('pack_modes').delete().eq('pack_id', pid); }
    else { const { data, error } = await sb.from('packs').insert(row).select().single(); if (error) return toast('Error: ' + error.message); pid = data.id; }
    if (ids.length && !await run(sb.from('pack_modes').insert(ids.map(m => ({ pack_id: pid, mode_id: m }))))) return;
    S.editPack = null; toast('Pack saved'); await refresh(); return;
  }
  if (kind === 'changelog') {
    const row = { list: d.list, body: d.body.trim() }; if (d.date) row.created_at = new Date(d.date + 'T12:00:00').toISOString();
    if (await run(sb.from('changelog').insert(row), 'Posted')) { S.clDraft = null; await refresh(); } return;
  }
  if (kind === 'title') { if (await run(sb.from('titles').insert({ name: d.name.trim(), color: d.color, description: d.description || null }), 'Title added')) await refresh(); return; }
  if (kind === 'settings') {
    const row = { site_name: d.site_name, tagline: d.tagline, logo_url: d.logo_url || null, discord_invite: d.discord_invite || null, about: d.about, main_cutoff: +d.main_cutoff || 75, extended_cutoff: +d.extended_cutoff || 150 };
    if (await run(sb.from('site_settings').update(row).eq('id', 1), 'Saved')) await refresh();
  }
});

/* ---------------- init ---------------- */
async function init() {
  window.addEventListener('hashchange', () => { if (sb || !configured) render(); });
  if (!configured) {
    app.innerHTML = `<div class="card"><h1>Almost there 🎉</h1><p>The site is deployed, but it isn't connected to a database yet. Open <code>js/config.js</code> and paste your Supabase URL and anon key, then follow the README.</p></div>`;
    return;
  }
  sb = supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { flowType: 'pkce' } });
  const { data } = await sb.auth.getSession();
  S.user = data.session?.user || null;
  await loadProfile(); await loadData(); render();
  sb.auth.onAuthStateChange((_ev, sess) => {
    const u = sess?.user || null;
    if (u?.id === S.user?.id) return;
    setTimeout(async () => { S.user = u; await loadProfile(); await loadData(); render(); }, 0);
  });
}
init();
})();
