(() => {
'use strict';
const cfg = window.SITE_CONFIG || {};
const API = String(cfg.API_URL || '').replace(/\/$/, '');
const configured = API && !API.includes('YOUR_');
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => (/^(https?:\/\/|images\/)/i.test(u || '') ? u : '');
const LIST = { median: 'Median List', absolute: 'Absolute List' };
const app = $('#app');

const S = {
  user: null, profile: null,
  settings: { site_name: 'Max Mode List', main_cutoff: 75, extended_cutoff: 150, top_points: 2000, decay_percent: 3 },
  eff: [], modes: [], packs: [], packModes: [], changelog: [], titles: [], userTitles: [], completions: [], profiles: [],
  adminTab: 'modes', editMode: null, editPack: null, clDraft: null
};
let ready = false;
let token = null;
try { token = localStorage.getItem('mm_token'); } catch (_) {}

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
const groupOf = m => (m.link_id ? S.modes.filter(x => x.link_id === m.link_id) : [m]); // a mode on BOTH lists = 2 linked rows
// A verifier is matched to the player account with the same name (or the account picked in admin), and counts as a victor.
const verifierUser = m => S.profiles.find(p => p.id === m.verifier_id) || (m.verifier ? S.profiles.find(p => p.role !== 'pending' && p.username.toLowerCase() === m.verifier.trim().toLowerCase()) : null) || null;
function buildEff() {
  const have = new Set(S.completions.map(c => c.user_id + '|' + c.mode_id)), extra = [];
  S.modes.forEach(m => { const u = verifierUser(m); if (u && !have.has(u.id + '|' + m.id)) extra.push({ id: 'v-' + m.id, user_id: u.id, mode_id: m.id, proof_url: 'verifier', status: 'approved', created_at: m.created_at }); });
  S.eff = S.completions.concat(extra);
}
const verifierName = m => verifierUser(m)?.username || m.verifier || 'Unknown';
function victorsOf(m) {
  const ids = new Set(groupOf(m).map(x => x.id)), seen = new Set(), out = [];
  S.eff.filter(c => c.status === 'approved' && ids.has(c.mode_id)).sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).forEach(c => {
    if (seen.has(c.user_id)) return; seen.add(c.user_id);
    const p = S.profiles.find(x => x.id === c.user_id); if (p) out.push({ p, c });
  });
  return out;
}
// Points come from the position: #1 = top_points (2000), each place below is decay_percent (3%) lower.
// A mode's own override replaces its number only - neighbours keep what the position gives them.
const autoPoints = pos => Math.round((S.settings.top_points || 2000) * Math.pow(1 - (S.settings.decay_percent ?? 3) / 100, Math.max(1, pos) - 1));
const pointsOf = m => (m.points_override != null ? m.points_override : autoPoints(m.position));
const rngBar = n => `<span class="rng" title="RNG ${n}/10"><span style="width:${n * 10}%"></span></span> ${n}/10`;

/* ---------------- data (Cloudflare Worker API: D1 + R2) ---------------- */
async function api(path, opts = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  let body;
  if (opts.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.body); }
  const r = await fetch(API + path, { method: opts.method || 'GET', headers, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
async function loadData() {
  try {
    const d = await api('/api/data');
    if (d.settings) S.settings = d.settings;
    S.modes = d.modes; S.packs = d.packs; S.packModes = d.pack_modes; S.changelog = d.changelog;
    S.titles = d.titles; S.userTitles = d.user_titles; S.completions = d.completions; S.profiles = d.profiles;
    S.user = S.profile = d.me || null;
    buildEff();
    if (token && !d.me) { token = null; try { localStorage.removeItem('mm_token'); } catch (_) {} }
  } catch (e) { toast('Data error: ' + e.message); }
}
async function refresh() { await loadData(); render(); }
async function run(promise, okMsg) {
  try { await promise; if (okMsg) toast(okMsg); return true; }
  catch (e) { toast('Error: ' + e.message); return false; }
}

/* ---------------- scoring ---------------- */
function computeBoard(kind) {
  const modeById = Object.fromEntries(S.modes.map(m => [m.id, m]));
  const groups = {}; S.modes.forEach(m => (groups[m.link_id || m.id] ||= []).push(m));
  const users = {};
  const get = id => (users[id] ||= { id, med: 0, abs: 0, comb: 0, bonus: 0, cm: 0, ca: 0, cc: 0, set: new Set(), done: new Set(), rows: [], packs: 0 });
  S.profiles.filter(p => p.role !== 'pending').forEach(p => get(p.id)); // everyone whitelisted shows up, even with 0 points
  S.eff.filter(c => c.status === 'approved').forEach(c => {
    const m = modeById[c.mode_id]; if (!m) return;
    const key = m.link_id || m.id, u = get(c.user_id);
    if (u.done.has(key)) return; u.done.add(key); // finishing a both-lists mode counts for both lists, once in Combined
    let top = 0;
    groups[key].forEach(r => {
      u.set.add(r.id); u.rows.push(r); top = Math.max(top, pointsOf(r));
      if (r.list === 'median') { u.med += pointsOf(r); u.cm++; } else { u.abs += pointsOf(r); u.ca++; }
    });
    u.comb += top; u.cc++;
  });
  Object.values(users).forEach(u => S.packs.forEach(p => {
    const ids = S.packModes.filter(x => x.pack_id === p.id).map(x => x.mode_id);
    if (ids.length && ids.every(i => u.set.has(i))) {
      u.packs++;
      if (p.list === 'median') u.med += p.reward_points; else if (p.list === 'absolute') u.abs += p.reward_points; else u.bonus += p.reward_points;
    }
  }));
  const hardest = rows => rows.slice().sort((x, y) => pointsOf(y) - pointsOf(x) || x.position - y.position)[0] || null;
  return Object.values(users).map(u => {
    const pts = kind === 'median' ? u.med : kind === 'absolute' ? u.abs : u.comb + u.bonus;
    const cnt = kind === 'median' ? u.cm : kind === 'absolute' ? u.ca : u.cc;
    const best = hardest(kind === 'combined' ? u.rows : u.rows.filter(r => r.list === kind));
    return { ...u, pts, cnt, hardest: best, profile: S.profiles.find(p => p.id === u.id) };
  }).filter(u => u.profile).sort((x, y) => y.pts - x.pts || x.profile.username.localeCompare(y.profile.username));
}
function doneRowIds(uid) {
  const keys = new Set(S.eff.filter(c => c.user_id === uid && c.status === 'approved').map(c => { const m = S.modes.find(x => x.id === c.mode_id); return m && (m.link_id || m.id); }).filter(Boolean));
  return new Set(S.modes.filter(m => keys.has(m.link_id || m.id)).map(m => m.id));
}
function packProgress(p, uid) {
  const ids = S.packModes.filter(x => x.pack_id === p.id).map(x => x.mode_id);
  const done = doneRowIds(uid);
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
  const grp = groupOf(m), ids = grp.map(x => x.id), other = grp.find(x => x.id !== m.id);
  const mine = S.eff.find(c => ids.includes(c.mode_id) && c.user_id === S.user?.id);
  const victors = victorsOf(m);
  let div = '';
  if (m.position === 1) div = `<div class="divider">Main List (Top ${mc})</div>`;
  else if (m.position === mc + 1) div = `<div class="divider">Extended List (Top ${ec})</div>`;
  else if (m.position === ec + 1) div = `<div class="divider">Legacy List</div>`;
  const submit = !S.user ? '<p class="muted">Log in with Discord to submit completions.</p>'
    : !isMember() ? '<p class="muted">Your account must be whitelisted to submit.</p>'
    : mine ? (mine.proof_url === 'verifier' ? '<p>You verified this mode ✅</p>' : `<p>Your submission: <span class="badge st-${esc(mine.status)}">${esc(mine.status)}</span></p>`)
    : `<form data-form="submit" data-mode="${esc(m.id)}" class="inline"><input name="proof" type="url" placeholder="Proof video URL" required style="width:340px"><button>Submit completion</button></form>`;
  return `${div}<div class="row ${m.position <= 3 ? 'top' + m.position : ''}" data-act="toggle" data-id="${esc(m.id)}">
    <div class="rank">#${m.position}</div>${thumb(m.thumbnail_url)}
    <div class="info"><div class="name">${esc(m.name)}</div><div class="muted sub">Verified by ${esc(verifierName(m))} · ${victors.length} victor${victors.length === 1 ? '' : 's'}</div></div>
    <div class="stats"><div><span class="pts">${pointsOf(m)}</span> skill pts</div><div>RNG ${rngBar(m.rng)}</div></div></div>
    <div class="detail" id="d-${esc(m.id)}" hidden>
      <div class="facts">
        <div class="fact"><div class="k">Game</div><div class="v">${esc(m.game || 'Not set')}</div></div>
        <div class="fact"><div class="k">Verifier</div><div class="v">${esc(verifierName(m))}</div></div>
        ${other ? `<div class="fact"><div class="k">Also on</div><div class="v">${LIST[other.list]} #${other.position}</div></div>` : ''}
      </div>
      ${m.description ? `<p>${esc(m.description)}</p>` : ''}
      <h3>Victors (${victors.length})</h3>
      ${victors.length ? `<div class="victors">${victors.map(({ p, c }) => `<a class="victor" href="#/player/${esc(p.id)}">${avatar(p)}${esc(p.username)}${c.proof_url === 'verifier' ? ' <span class="muted">(verifier)</span>' : ''}</a>`).join('')}</div>` : '<p class="muted">No victors yet.</p>'}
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
  <div class="card"><table><tr><th>#</th><th>Player</th><th>Hardest maxmode beaten</th><th>Modes</th><th>Packs</th><th>Points</th></tr>
  ${rows.map((u, i) => `<tr><td class="lb-rank">${i + 1}</td><td><a class="who" href="#/player/${esc(u.id)}">${avatar(u.profile)}${esc(u.profile.username)}</a>${titleBadges(u.id)}</td><td>${u.hardest ? `<b>${esc(u.hardest.name)}</b> <span class="muted">(${kind === 'combined' ? LIST[u.hardest.list] + ' ' : ''}#${u.hardest.position} · ${pointsOf(u.hardest)} pts)</span>` : '—'}</td><td>${u.cnt}</td><td>${u.packs}</td><td class="pts">${u.pts}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">No whitelisted players yet.</td></tr>'}</table></div>`;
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
  const mine = S.eff.filter(c => c.user_id === id && (c.status === 'approved' || id === S.user?.id));
  app.innerHTML = `<div class="card"><div class="who"><h1>${avatar(p)} ${esc(p.username)}</h1>${titleBadges(id)}</div>
  <p><span class="pts">${row?.pts || 0}</span> total points · ${row?.cnt || 0} modes · ${row?.packs || 0} packs</p></div>
  <h2>Completions</h2>` + (mine.map(c => { const m = S.modes.find(x => x.id === c.mode_id); return m ? `<div class="cl ${esc(m.list)}">${esc(m.name)} <span class="muted">(${LIST[m.list]} #${m.position}, ${pointsOf(m)} pts)</span> <span class="badge st-${esc(c.status)}">${esc(c.status)}</span> ${c.proof_url === 'verifier' ? '<span class="muted">(verifier)</span>' : `<a href="${esc(safeUrl(c.proof_url))}" target="_blank" rel="noopener noreferrer">proof ↗</a>`}</div>` : ''; }).join('') || '<p class="muted">None yet.</p>');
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
    modesFor(l).map(m => `<tr><td>${m.position}</td><td>${esc(m.name)}${m.link_id ? ' <span class="badge">both lists</span>' : ''}</td><td>${pointsOf(m)}${m.points_override != null ? ' <span class="badge">manual</span>' : ''}</td><td>${m.rng}</td>
    <td class="inline"><input type="number" min="1" value="${m.position}" id="mv-${esc(m.id)}"><button class="small" data-act="move" data-id="${esc(m.id)}">Go</button></td>
    <td><button class="ghost small" data-act="swap" data-id="${esc(m.id)}">Swap…</button> <button class="ghost small" data-act="editmode" data-id="${esc(m.id)}">Edit</button> <button class="danger small" data-act="delmode" data-id="${esc(m.id)}">Delete</button></td></tr>`).join('') + '</table>').join('');
  return `<div class="card"><h2>${e.id ? 'Edit mode' : 'Add mode'}</h2><form data-form="mode">
  <div class="grid2"><div><label>Name</label><input name="name" required value="${esc(e.name)}"></div>
  <div><label>Verifier name</label><input name="verifier" value="${esc(e.verifier)}"></div>
  <div><label>Verifier account (earns the mode's points)</label><select name="verifier_id"><option value="">— none —</option>${S.profiles.filter(p => p.role !== 'pending').sort((x, y) => x.username.localeCompare(y.username)).map(p => `<option value="${esc(p.id)}" ${e.verifier_id === p.id ? 'selected' : ''}>${esc(p.username)}</option>`).join('')}</select></div>
  <div><label>Game (shown when the mode is opened)</label><input name="game" value="${esc(e.game)}" placeholder="e.g. Five Nights at Freddy's 2"></div>
  <div><label>List</label><select name="list" ${e.id ? 'disabled' : ''}><option value="median" ${e.list === 'median' ? 'selected' : ''}>Median List</option><option value="absolute" ${e.list === 'absolute' ? 'selected' : ''}>Absolute List</option>${e.id ? '' : '<option value="both">Both lists</option>'}</select>${e.link_id ? '<div class="muted" style="font-size:13px;margin-top:4px">On both lists — details, verifier and points are shared; position is per list.</div>' : ''}</div>
  <div class="pos-median" ${(e.list || 'median') === 'absolute' ? 'hidden' : ''}><label>Median position (# — blank = bottom)</label><input name="position_median" type="number" min="1" value="${e.id && e.list === 'median' ? e.position : ''}"></div>
  <div class="pos-absolute" ${(e.list || 'median') === 'median' ? 'hidden' : ''}><label>Absolute position (# — blank = bottom)</label><input name="position_absolute" type="number" min="1" value="${e.id && e.list === 'absolute' ? e.position : ''}"></div>
  <div><label>Skill points override (blank = automatic)</label><input name="points_override" type="number" min="0" value="${e.points_override ?? ''}" placeholder="${e.id ? 'automatic: ' + autoPoints(e.position) : 'automatic from its position'}"><div class="muted" style="font-size:13px;margin-top:4px">Automatic = ${S.settings.top_points} for #1, ${S.settings.decay_percent}% lower each place. Setting a number changes only this mode.</div></div>
  <div><label>RNG (0–10)</label><input name="rng" type="number" min="0" max="10" required value="${e.rng ?? 0}"></div>
  <div><label>Thumbnail (paste URL or upload)</label><input name="thumbnail_url" value="${esc(e.thumbnail_url)}"><input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-upload="thumbnail_url" style="margin-top:6px"></div>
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
  <div><label>Thumbnail (paste URL or upload)</label><input name="thumbnail_url" value="${esc(e.thumbnail_url)}"><input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-upload="thumbnail_url" style="margin-top:6px"></div></div>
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
  <div><label>Logo (paste URL or upload)</label><input name="logo_url" value="${esc(s.logo_url)}"><input type="file" accept="image/png,image/jpeg,image/gif,image/webp" data-upload="logo_url" style="margin-top:6px"></div>
  <div><label>Discord invite URL</label><input name="discord_invite" value="${esc(s.discord_invite)}"></div>
  <div><label>Main List cutoff (Top …)</label><input name="main_cutoff" type="number" min="1" value="${s.main_cutoff}"></div>
  <div><label>Extended List cutoff (Top …)</label><input name="extended_cutoff" type="number" min="1" value="${s.extended_cutoff}"></div>
  <div><label>Points for #1</label><input name="top_points" type="number" min="1" value="${s.top_points}"></div>
  <div><label>Drop per place (%)</label><input name="decay_percent" type="number" min="0" max="50" step="0.1" value="${s.decay_percent}"></div></div>
  <label>About text</label><textarea name="about">${esc(s.about)}</textarea><p><button>Save</button></p></form></div>`;
}

/* ---------------- events ---------------- */
const val = (f, n) => (f.elements[n]?.value || '').trim();
const post = (path, body) => api(path, { method: 'POST', body });
const patch = (path, body) => api(path, { method: 'PATCH', body });
const del = path => api(path, { method: 'DELETE' });

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const act = el.dataset.act, id = el.dataset.id;
  if (act === 'toggle') { const d = document.getElementById('d-' + id); if (d) d.hidden = !d.hidden; return; }
  if (el.tagName === 'A') e.preventDefault();
  if (el.closest('.detail')) return;
  const A = {
    discord: () => { location.href = API + '/auth/discord'; },
    closewelcome: () => { try { sessionStorage.setItem('welcomed', '1'); } catch (_) {} updateModal(); },
    logout: async () => { token = null; try { localStorage.removeItem('mm_token'); } catch (_) {} S.user = S.profile = null; location.hash = '#/median'; await refresh(); },
    recheck: async () => { await loadData(); render(); },
    atab: () => { S.adminTab = el.dataset.tab; render(); },
    move: async () => { const n = +$('#mv-' + id).value; const m = S.modes.find(x => x.id === id); if (await run(post(`/api/admin/modes/${id}/move`, { position: n }), 'Moved')) { S.clDraft = { list: m.list, type: 'moved', x: m.name }; await refresh(); } },
    swap: async () => { const m = S.modes.find(x => x.id === id); const n = +prompt(`Swap "${m.name}" with the mode at position # (same list):`); if (!n) return; const o = modesFor(m.list).find(x => x.position === n); if (!o) return toast('No mode at that position'); if (await run(post('/api/admin/swap', { a: id, b: o.id }), 'Swapped')) { S.clDraft = { list: m.list, type: 'swapped', x: m.name }; await refresh(); } },
    editmode: () => { S.editMode = S.modes.find(x => x.id === id); render(); scrollTo(0, 0); },
    canceledit: () => { S.editMode = null; render(); },
    delmode: async () => { if (confirm('Delete this mode? Completions of it are removed too.') && await run(del(`/api/admin/modes/${id}`), 'Deleted')) await refresh(); },
    approvesub: async () => { if (await run(patch(`/api/admin/completions/${id}`, { status: 'approved' }), 'Approved')) await refresh(); },
    rejectsub: async () => { if (await run(del(`/api/admin/completions/${id}`), 'Rejected')) await refresh(); },
    editpack: () => { S.editPack = S.packs.find(x => x.id === id); render(); scrollTo(0, 0); },
    cancelpack: () => { S.editPack = null; render(); },
    delpack: async () => { if (confirm('Delete this pack?') && await run(del(`/api/admin/packs/${id}`), 'Deleted')) await refresh(); },
    delcl: async () => { if (await run(del(`/api/admin/changelog/${id}`), 'Deleted')) await refresh(); },
    approve: async () => { if (await run(patch(`/api/admin/users/${id}`, { role: 'member' }), 'Whitelisted')) await refresh(); },
    revoke: async () => { if (confirm('Move this user back to the waiting list?') && await run(patch(`/api/admin/users/${id}`, { role: 'pending' }), 'Revoked')) await refresh(); },
    givetitle: async () => { const tid = $('#ti-' + el.dataset.uid).value; if (tid && await run(post('/api/admin/user-titles', { user_id: el.dataset.uid, title_id: tid }), 'Title given')) await refresh(); },
    rmtitle: async () => { if (await run(del(`/api/admin/user-titles?user_id=${encodeURIComponent(el.dataset.uid)}&title_id=${encodeURIComponent(el.dataset.tid)}`), 'Title removed')) await refresh(); },
    deltitle: async () => { if (confirm('Delete this title for everyone?') && await run(del(`/api/admin/titles/${id}`), 'Deleted')) await refresh(); },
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

document.addEventListener('change', e => {
  const sel = e.target.closest('form[data-form="mode"] select[name="list"]'); if (!sel) return;
  const f = sel.form;
  f.querySelector('.pos-median').hidden = sel.value === 'absolute';
  f.querySelector('.pos-absolute').hidden = sel.value === 'median';
});

// image upload -> Cloudflare R2 (admin only)
document.addEventListener('change', async e => {
  const inp = e.target.closest('input[data-upload]'); if (!inp || !inp.files[0]) return;
  const file = inp.files[0];
  if (file.size > 5 * 1024 * 1024) return toast('Image must be under 5 MB');
  toast('Uploading…');
  try {
    const r = await fetch(API + '/api/admin/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': file.type }, body: file });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || r.statusText);
    inp.form.elements[inp.dataset.upload].value = j.url; toast('Uploaded — now save the form');
  } catch (err) { toast('Upload failed: ' + err.message); }
});

document.addEventListener('submit', async e => {
  const f = e.target, kind = f.dataset.form; if (!kind) return;
  e.preventDefault();
  if (kind === 'adminlogin') {
    if (!await run(post('/auth/admin', { email: val(f, 'email'), password: f.elements.password.value }))) return;
    await loadData();
    if (isAdmin()) { toast('Welcome, admin'); location.hash = '#/admin'; render(); }
    return;
  }
  if (kind === 'submit') {
    const proof = val(f, 'proof'); if (!safeUrl(proof)) return toast('Enter a valid http(s) link');
    if (await run(post('/api/completions', { mode_id: f.dataset.mode, proof_url: proof }), 'Submitted for review')) await refresh();
    return;
  }
  if (!isAdmin()) return toast('Admins only');
  const d = Object.fromEntries(new FormData(f));
  if (kind === 'mode') {
    const ed = S.editMode;
    const row = { name: d.name.trim(), verifier: d.verifier, verifier_id: d.verifier_id, game: d.game, points_override: d.points_override, rng: Math.min(10, Math.max(0, +d.rng || 0)), thumbnail_url: d.thumbnail_url, video_url: d.video_url, description: d.description };
    const list = ed?.list || d.list;
    if (ed) {
      if (!await run(patch(`/api/admin/modes/${ed.id}`, row))) return;
      const want = +d['position_' + ed.list];
      if (want && want !== ed.position && !await run(post(`/api/admin/modes/${ed.id}/move`, { position: want }))) return;
    } else {
      const body = { ...row, list };
      if (list === 'both') { body.position_median = +d.position_median || undefined; body.position_absolute = +d.position_absolute || undefined; }
      else body.position = +d['position_' + list] || undefined;
      if (!await run(post('/api/admin/modes', body))) return;
    }
    S.clDraft = { list: list === 'both' ? 'median' : list, type: ed ? 'moved' : 'placed', x: row.name }; S.editMode = null;
    toast(ed ? 'Saved' : list === 'both' ? 'Mode added to both lists — log it in the Changelog tab (once per list)' : 'Mode added — log it in the Changelog tab'); await refresh(); return;
  }
  if (kind === 'pack') {
    const row = { name: d.name, description: d.description, reward: d.reward, reward_points: +d.reward_points || 0, list: d.list, thumbnail_url: d.thumbnail_url, modes: [...f.elements.modes.selectedOptions].map(o => o.value) };
    const ok = S.editPack ? await run(patch(`/api/admin/packs/${S.editPack.id}`, row)) : await run(post('/api/admin/packs', row));
    if (ok) { S.editPack = null; toast('Pack saved'); await refresh(); } return;
  }
  if (kind === 'changelog') {
    const row = { list: d.list, body: d.body }; if (d.date) row.created_at = new Date(d.date + 'T12:00:00').toISOString();
    if (await run(post('/api/admin/changelog', row), 'Posted')) { S.clDraft = null; await refresh(); } return;
  }
  if (kind === 'title') { if (await run(post('/api/admin/titles', { name: d.name, color: d.color, description: d.description }), 'Title added')) await refresh(); return; }
  if (kind === 'settings') {
    if (await run(patch('/api/admin/settings', { site_name: d.site_name, tagline: d.tagline, logo_url: d.logo_url, discord_invite: d.discord_invite, about: d.about, main_cutoff: +d.main_cutoff || 75, extended_cutoff: +d.extended_cutoff || 150, top_points: +d.top_points || 2000, decay_percent: d.decay_percent === '' ? 3 : +d.decay_percent }), 'Saved')) await refresh();
  }
});

/* ---------------- init ---------------- */
async function init() {
  window.addEventListener('hashchange', () => { if (ready) render(); });
  if (!configured) {
    app.innerHTML = `<div class="card"><h1>Almost there 🎉</h1><p>The site is deployed, but it isn't connected to its API yet. Open <code>js/config.js</code>, set <code>API_URL</code> to your Cloudflare Worker address, then follow the README.</p></div>`;
    return;
  }
  const u = new URL(location.href), t = u.searchParams.get('token');
  if (t) { // returning from Discord login: keep the token, then clean it out of the address bar
    token = t; try { localStorage.setItem('mm_token', t); } catch (_) {}
    u.searchParams.delete('token'); history.replaceState(null, '', u.pathname + u.search + u.hash);
  }
  await loadData(); ready = true; render();
}
init();
})();
