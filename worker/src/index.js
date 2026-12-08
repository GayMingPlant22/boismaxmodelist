// Max Mode List API - Cloudflare Worker + D1 (data) + R2 (images)
// Handles Discord login, the admin login, and every data read/write.

const enc = new TextEncoder();
const LISTS = ['median', 'absolute'];
const PACK_LISTS = ['both', 'median', 'absolute'];
const MAX_IMAGE = 5 * 1024 * 1024;
const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/* ---------- small utils ---------- */
const b64u = {
  enc: buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
};
const str = (v, max = 500) => { const s = String(v ?? '').trim().slice(0, max); return s || null; };
const int = (v, min, max) => { let n = Math.round(+v); if (!Number.isFinite(n)) n = min; return Math.min(max, Math.max(min, n)); };
const link = v => {
  const s = str(v, 1000); if (!s) return null;
  if (!/^(https?:\/\/|images\/)/i.test(s)) throw new HttpError(400, 'Links must start with http(s):// or images/');
  return s;
};
const now = () => new Date().toISOString();
const corsHeaders = env => ({
  'Access-Control-Allow-Origin': new URL(env.SITE_URL).origin,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'Vary': 'Origin'
});
const json = (env, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders(env) } });
const all = async stmt => (await stmt.all()).results || [];

/* ---------- JWT (HS256) ---------- */
const hmacKey = (secret, usage) => crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, usage);
async function signJWT(payload, secret) {
  const h = b64u.enc(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const p = b64u.enc(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret, ['sign']), enc.encode(`${h}.${p}`));
  return `${h}.${p}.${b64u.enc(sig)}`;
}
async function verifyJWT(token, secret) {
  try {
    const parts = String(token || '').split('.'); if (parts.length !== 3) return null;
    const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret, ['verify']), b64u.dec(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64u.dec(parts[1])));
    return payload.exp && payload.exp > Date.now() / 1000 ? payload : null;
  } catch { return null; }
}

/* ---------- admin password (PBKDF2, never stored in plain text) ---------- */
async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256));
}
function safeEqual(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i]; return r === 0; }
async function checkAdmin(env, email, password) {
  const emailOk = safeEqual(enc.encode(String(email || '').trim().toLowerCase()), enc.encode(String(env.ADMIN_EMAIL || '').trim().toLowerCase()));
  const [scheme, iters, salt, hash] = String(env.ADMIN_PASSWORD_HASH || '').split('$');
  if (scheme !== 'pbkdf2' || !salt || !hash) return false;
  const derived = await pbkdf2(String(password || ''), b64u.dec(salt), +iters);
  return safeEqual(derived, b64u.dec(hash)) && emailOk;
}

/* ---------- auth ---------- */
async function getUser(req, env) {
  const m = /^Bearer (.+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  const p = await verifyJWT(m[1], env.JWT_SECRET);
  if (!p) return null;
  return (await env.DB.prepare('SELECT id, username, avatar_url, role, created_at FROM users WHERE id = ?').bind(p.sub).first()) || null;
}

function discordStart(env, url) {
  const nonce = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID, redirect_uri: `${url.origin}/auth/discord/callback`,
    response_type: 'code', scope: 'identify', state: nonce
  });
  return new Response(null, { status: 302, headers: {
    Location: `https://discord.com/api/oauth2/authorize?${params}`,
    'Set-Cookie': `oauth_state=${nonce}; HttpOnly; Secure; SameSite=Lax; Path=/auth; Max-Age=600`
  } });
}

async function discordCallback(req, env, url) {
  const cookie = /(?:^|;\s*)oauth_state=([^;]+)/.exec(req.headers.get('Cookie') || '')?.[1];
  const state = url.searchParams.get('state'), code = url.searchParams.get('code');
  if (!code || !state || state !== cookie) throw new HttpError(400, 'Login expired - go back and try again');
  const tr = await fetch('https://discord.com/api/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: `${url.origin}/auth/discord/callback` })
  });
  if (!tr.ok) throw new HttpError(400, 'Discord login failed');
  const { access_token } = await tr.json();
  const ur = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${access_token}` } });
  if (!ur.ok) throw new HttpError(400, 'Could not read Discord profile');
  const d = await ur.json();
  const username = str(d.global_name || d.username, 80) || 'Player';
  const avatar = d.avatar ? `https://cdn.discordapp.com/avatars/${d.id}/${d.avatar}.png?size=64` : null;
  let user = await env.DB.prepare('SELECT id FROM users WHERE discord_id = ?').bind(d.id).first();
  if (user) await env.DB.prepare('UPDATE users SET username = ?, avatar_url = ? WHERE id = ?').bind(username, avatar, user.id).run();
  else {
    user = { id: crypto.randomUUID() };
    await env.DB.prepare("INSERT INTO users (id, discord_id, username, avatar_url, role, created_at) VALUES (?, ?, ?, ?, 'pending', ?)").bind(user.id, d.id, username, avatar, now()).run();
  }
  const token = await signJWT({ sub: user.id, exp: Math.floor(Date.now() / 1000) + 14 * 86400 }, env.JWT_SECRET);
  const back = new URL(env.SITE_URL); back.searchParams.set('token', token);
  return new Response(null, { status: 302, headers: { Location: back.toString(), 'Set-Cookie': 'oauth_state=; Path=/auth; Max-Age=0' } });
}

// Only a user who is already logged in with Discord can use this. Correct credentials make that account an admin.
async function adminLogin(req, env, me) {
  if (!me) throw new HttpError(401, 'Log in with Discord first');
  const ip = req.headers.get('CF-Connecting-IP') || 'unknown';
  // Set the secret DISABLE_ADMIN_LIMIT=1 to switch the attempt limit off; delete it to switch it back on.
  const limited = env.DISABLE_ADMIN_LIMIT !== '1';
  if (limited) {
    const since = Date.now() - 15 * 60 * 1000;
    await env.DB.prepare('DELETE FROM login_attempts WHERE ts < ?').bind(since).run();
    const tries = await env.DB.prepare('SELECT COUNT(*) AS n FROM login_attempts WHERE ip = ?').bind(ip).first();
    if (tries.n >= 5) throw new HttpError(429, 'Too many attempts - try again in 15 minutes');
  }
  const body = await req.json().catch(() => ({}));
  if (!await checkAdmin(env, body.email, body.password)) {
    if (limited) await env.DB.prepare('INSERT INTO login_attempts (ip, ts) VALUES (?, ?)').bind(ip, Date.now()).run();
    throw new HttpError(401, 'Wrong email or password');
  }
  await env.DB.prepare('DELETE FROM login_attempts WHERE ip = ?').bind(ip).run();
  await env.DB.prepare("UPDATE users SET role = 'admin' WHERE id = ?").bind(me.id).run();
  return json(env, { ok: true });
}

/* ---------- reads ---------- */
async function getData(env, me) {
  const admin = me?.role === 'admin', uid = me?.id || '';
  const q = (sql, ...b) => env.DB.prepare(sql).bind(...b);
  const [settings, modes, packs, pm, cl, titles, ut, comps, users] = await env.DB.batch([
    q('SELECT * FROM site_settings WHERE id = 1'),
    q('SELECT * FROM maxmodes ORDER BY position'),
    q('SELECT * FROM packs ORDER BY created_at'),
    q('SELECT * FROM pack_modes'),
    q('SELECT * FROM changelog ORDER BY created_at DESC'),
    q('SELECT * FROM titles ORDER BY name'),
    q('SELECT * FROM user_titles'),
    admin ? q('SELECT * FROM completions ORDER BY created_at DESC')
      : q("SELECT * FROM completions WHERE status = 'approved' OR user_id = ? ORDER BY created_at DESC", uid),
    admin ? q('SELECT id, username, avatar_url, role, created_at FROM users ORDER BY created_at')
      : q("SELECT id, username, avatar_url, role, created_at FROM users WHERE role IN ('member','admin') OR id = ? ORDER BY created_at", uid)
  ]);
  return {
    me, settings: settings.results[0] || null, modes: modes.results, packs: packs.results, pack_modes: pm.results,
    changelog: cl.results, titles: titles.results, user_titles: ut.results, completions: comps.results, profiles: users.results
  };
}

/* ---------- ordering ---------- */
async function reorder(env, list, ids) {
  const rows = await all(env.DB.prepare('SELECT id, position FROM maxmodes WHERE list = ?').bind(list));
  const pos = Object.fromEntries(rows.map(r => [r.id, r.position]));
  const stmts = ids.map((id, i) => pos[id] !== i + 1 ? env.DB.prepare('UPDATE maxmodes SET position = ? WHERE id = ?').bind(i + 1, id) : null).filter(Boolean);
  if (stmts.length) await env.DB.batch(stmts);
}
async function moveMode(env, id, position) {
  const mode = await env.DB.prepare('SELECT list FROM maxmodes WHERE id = ?').bind(id).first();
  if (!mode) throw new HttpError(404, 'Mode not found');
  const ids = (await all(env.DB.prepare('SELECT id FROM maxmodes WHERE list = ? ORDER BY position').bind(mode.list))).map(r => r.id).filter(x => x !== id);
  ids.splice(int(position, 1, ids.length + 1) - 1, 0, id);
  await reorder(env, mode.list, ids);
}

/* ---------- admin ---------- */
function modeFields(b, partial) {
  const o = {};
  if (!partial || 'name' in b) { o.name = str(b.name, 200); if (!o.name) throw new HttpError(400, 'Name required'); }
  if ('verifier' in b) o.verifier = str(b.verifier, 200);
  if ('game' in b) o.game = str(b.game, 200);
  if ('verifier_id' in b) o.verifier_id = str(b.verifier_id, 64);
  // blank = automatic (worked out from the position); a number = manual override for this mode only
  if ('points_override' in b) o.points_override = (b.points_override === '' || b.points_override == null) ? null : int(b.points_override, 0, 1000000);
  if ('rng' in b) o.rng = int(b.rng, 0, 10);
  for (const k of ['thumbnail_url', 'video_url']) if (k in b) o[k] = link(b[k]);
  if ('description' in b) o.description = str(b.description, 2000);
  return o;
}
async function update(env, table, id, f) {
  const keys = Object.keys(f); // keys come from the whitelisted builders above/below, never from the request
  if (!keys.length) return;
  await env.DB.prepare(`UPDATE ${table} SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id = ?`).bind(...keys.map(k => f[k]), id).run();
}
function packFields(b) {
  const o = { name: str(b.name, 200), description: str(b.description, 2000), reward: str(b.reward, 300), reward_points: int(b.reward_points, 0, 100000), list: PACK_LISTS.includes(b.list) ? b.list : 'both', thumbnail_url: link(b.thumbnail_url) };
  if (!o.name) throw new HttpError(400, 'Name required');
  return o;
}
async function setPackModes(env, packId, modeIds) {
  const stmts = [env.DB.prepare('DELETE FROM pack_modes WHERE pack_id = ?').bind(packId)];
  for (const m of [...new Set(modeIds || [])]) stmts.push(env.DB.prepare('INSERT OR IGNORE INTO pack_modes (pack_id, mode_id) SELECT ?, id FROM maxmodes WHERE id = ?').bind(packId, m));
  await env.DB.batch(stmts);
}

// A verifier can be linked to a player account; that account then earns the mode's points like any victor.
async function checkVerifier(env, f) {
  if (!('verifier_id' in f)) return;
  if (f.verifier_id && !await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(f.verifier_id).first()) throw new HttpError(400, 'Verifier account not found');
}
async function syncVerifier(env, ids, newId, oldId) {
  const stmts = [];
  if (oldId && oldId !== newId) for (const id of ids) stmts.push(env.DB.prepare("DELETE FROM completions WHERE user_id = ? AND mode_id = ? AND proof_url = 'verifier'").bind(oldId, id));
  if (newId) for (const id of ids) stmts.push(env.DB.prepare("INSERT INTO completions (id, user_id, mode_id, proof_url, status, created_at) VALUES (?,?,?,'verifier','approved',?) ON CONFLICT(user_id, mode_id) DO UPDATE SET status = 'approved'").bind(crypto.randomUUID(), newId, id, now()));
  if (stmts.length) await env.DB.batch(stmts);
}
// a mode on BOTH lists is two linked rows that share a link_id
async function siblings(env, id) {
  return (await all(env.DB.prepare('SELECT id FROM maxmodes WHERE id = ? OR (link_id IS NOT NULL AND link_id = (SELECT link_id FROM maxmodes WHERE id = ?))').bind(id, id))).map(r => r.id);
}
async function updateMany(env, ids, f) {
  const keys = Object.keys(f); // keys come from modeFields (whitelisted), never straight from the request
  if (!keys.length || !ids.length) return;
  await env.DB.prepare(`UPDATE maxmodes SET ${keys.map(k => k + ' = ?').join(', ')} WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...keys.map(k => f[k]), ...ids).run();
}

async function adminRoute(req, env, url) {
  const [res, id, sub] = url.pathname.split('/').slice(3), m = req.method;
  const b = ['POST', 'PATCH'].includes(m) && res !== 'upload' ? await req.json().catch(() => ({})) : {};
  const ok = (extra = {}) => json(env, { ok: true, ...extra });

  if (res === 'upload' && m === 'POST') {
    const type = (req.headers.get('Content-Type') || '').split(';')[0].trim();
    if (!IMAGE_TYPES[type]) throw new HttpError(400, 'Only PNG, JPG, GIF or WebP images');
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_IMAGE) throw new HttpError(400, 'Image must be under 5 MB');
    const key = `${crypto.randomUUID()}.${IMAGE_TYPES[type]}`;
    await env.IMAGES.put(key, buf, { httpMetadata: { contentType: type } });
    return ok({ url: `${url.origin}/img/${key}` });
  }

  if (res === 'modes') {
    if (m === 'POST' && !id) {
      const targets = b.list === 'both' ? LISTS : LISTS.includes(b.list) ? [b.list] : null;
      if (!targets) throw new HttpError(400, 'Pick a list');
      const f = { skill_points: 0, rng: 0, ...modeFields(b, false) };
      await checkVerifier(env, f);
      const link = targets.length > 1 ? crypto.randomUUID() : null, ids = [];
      for (const list of targets) {
        const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM maxmodes WHERE list = ?').bind(list).first()).n;
        const mid = crypto.randomUUID(); ids.push(mid);
        const cols = ['id', 'list', 'position', 'created_at', 'link_id', ...Object.keys(f)];
        await env.DB.prepare(`INSERT INTO maxmodes (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(mid, list, n + 1, now(), link, ...Object.values(f)).run();
        const want = b['position_' + list] || (targets.length === 1 ? b.position : null);
        if (want) await moveMode(env, mid, want);
      }
      await syncVerifier(env, ids, f.verifier_id || null, null);
      return ok({ ids });
    }
    if (m === 'POST' && sub === 'move') { await moveMode(env, id, b.position); return ok(); }
    if (m === 'PATCH') {
      const f = modeFields(b, true); await checkVerifier(env, f);
      const cur = await env.DB.prepare('SELECT verifier_id FROM maxmodes WHERE id = ?').bind(id).first();
      if (!cur) throw new HttpError(404, 'Mode not found');
      const ids = await siblings(env, id); // shared fields update both rows of a both-lists mode
      await updateMany(env, ids, f);
      if ('verifier_id' in f) await syncVerifier(env, ids, f.verifier_id, cur.verifier_id);
      return ok();
    }
    if (m === 'DELETE') {
      const mode = await env.DB.prepare('SELECT list FROM maxmodes WHERE id = ?').bind(id).first();
      if (!mode) throw new HttpError(404, 'Mode not found');
      await env.DB.batch([
        env.DB.prepare('DELETE FROM completions WHERE mode_id = ?').bind(id),
        env.DB.prepare('DELETE FROM pack_modes WHERE mode_id = ?').bind(id),
        env.DB.prepare('DELETE FROM maxmodes WHERE id = ?').bind(id)
      ]);
      const ids = (await all(env.DB.prepare('SELECT id FROM maxmodes WHERE list = ? ORDER BY position').bind(mode.list))).map(r => r.id);
      await reorder(env, mode.list, ids);
      return ok();
    }
  }
  if (res === 'swap' && m === 'POST') {
    const a = await env.DB.prepare('SELECT list, position FROM maxmodes WHERE id = ?').bind(b.a).first();
    const c = await env.DB.prepare('SELECT list, position FROM maxmodes WHERE id = ?').bind(b.b).first();
    if (!a || !c) throw new HttpError(404, 'Mode not found');
    if (a.list !== c.list) throw new HttpError(400, 'Modes are on different lists');
    await env.DB.batch([
      env.DB.prepare('UPDATE maxmodes SET position = ? WHERE id = ?').bind(c.position, b.a),
      env.DB.prepare('UPDATE maxmodes SET position = ? WHERE id = ?').bind(a.position, b.b)
    ]);
    return ok();
  }
  if (res === 'completions' && id) {
    if (m === 'PATCH') { if (b.status !== 'approved') throw new HttpError(400, 'Bad status'); await env.DB.prepare("UPDATE completions SET status = 'approved' WHERE id = ?").bind(id).run(); return ok(); }
    if (m === 'DELETE') { await env.DB.prepare('DELETE FROM completions WHERE id = ?').bind(id).run(); return ok(); }
  }
  if (res === 'packs') {
    if (m === 'POST' && !id) {
      const pid = crypto.randomUUID(), f = packFields(b);
      await env.DB.prepare('INSERT INTO packs (id, name, description, reward, reward_points, list, thumbnail_url, created_at) VALUES (?,?,?,?,?,?,?,?)').bind(pid, f.name, f.description, f.reward, f.reward_points, f.list, f.thumbnail_url, now()).run();
      await setPackModes(env, pid, b.modes); return ok({ id: pid });
    }
    if (m === 'PATCH') { await update(env, 'packs', id, packFields(b)); await setPackModes(env, id, b.modes); return ok(); }
    if (m === 'DELETE') { await env.DB.batch([env.DB.prepare('DELETE FROM pack_modes WHERE pack_id = ?').bind(id), env.DB.prepare('DELETE FROM packs WHERE id = ?').bind(id)]); return ok(); }
  }
  if (res === 'changelog') {
    if (m === 'POST') {
      const body = str(b.body, 2000); if (!body || !LISTS.includes(b.list)) throw new HttpError(400, 'Missing text or list');
      const when = b.created_at && !isNaN(Date.parse(b.created_at)) ? new Date(b.created_at).toISOString() : now();
      await env.DB.prepare('INSERT INTO changelog (id, list, body, created_at) VALUES (?,?,?,?)').bind(crypto.randomUUID(), b.list, body, when).run(); return ok();
    }
    if (m === 'DELETE') { await env.DB.prepare('DELETE FROM changelog WHERE id = ?').bind(id).run(); return ok(); }
  }
  if (res === 'users' && m === 'PATCH') {
    if (!['member', 'pending'].includes(b.role)) throw new HttpError(400, 'Bad role');
    await env.DB.prepare("UPDATE users SET role = ? WHERE id = ? AND role != 'admin'").bind(b.role, id).run(); return ok();
  }
  if (res === 'titles') {
    if (m === 'POST') {
      const name = str(b.name, 60); if (!name) throw new HttpError(400, 'Name required');
      const color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#ffd166';
      await env.DB.prepare('INSERT INTO titles (id, name, color, description) VALUES (?,?,?,?)').bind(crypto.randomUUID(), name, color, str(b.description, 300)).run(); return ok();
    }
    if (m === 'DELETE') { await env.DB.batch([env.DB.prepare('DELETE FROM user_titles WHERE title_id = ?').bind(id), env.DB.prepare('DELETE FROM titles WHERE id = ?').bind(id)]); return ok(); }
  }
  if (res === 'user-titles') {
    if (m === 'POST') { await env.DB.prepare('INSERT OR IGNORE INTO user_titles (user_id, title_id) VALUES (?, ?)').bind(String(b.user_id), String(b.title_id)).run(); return ok(); }
    if (m === 'DELETE') { await env.DB.prepare('DELETE FROM user_titles WHERE user_id = ? AND title_id = ?').bind(url.searchParams.get('user_id'), url.searchParams.get('title_id')).run(); return ok(); }
  }
  if (res === 'settings' && m === 'PATCH') {
    const f = {
      site_name: str(b.site_name, 100) || 'Max Mode List', tagline: str(b.tagline, 200), logo_url: link(b.logo_url),
      about: str(b.about, 5000), discord_invite: link(b.discord_invite),
      main_cutoff: int(b.main_cutoff, 1, 1000), extended_cutoff: int(b.extended_cutoff, 1, 2000),
      top_points: int(b.top_points, 1, 1000000), decay_percent: Math.min(50, Math.max(0, Math.round((+b.decay_percent || 0) * 100) / 100))
    };
    await update(env, 'site_settings', 1, f); return ok();
  }
  throw new HttpError(404, 'Not found');
}

/* ---------- public ---------- */
async function submitCompletion(req, env, me) {
  if (!me || !['member', 'admin'].includes(me.role)) throw new HttpError(403, 'Your account must be whitelisted to submit');
  const b = await req.json().catch(() => ({}));
  const proof = link(b.proof_url); if (!proof || !/^https?:/i.test(proof)) throw new HttpError(400, 'Enter a valid http(s) proof link');
  const mode = await env.DB.prepare('SELECT id FROM maxmodes WHERE id = ?').bind(String(b.mode_id)).first();
  if (!mode) throw new HttpError(404, 'Mode not found');
  try {
    await env.DB.prepare("INSERT INTO completions (id, user_id, mode_id, proof_url, status, created_at) VALUES (?,?,?,?, 'pending', ?)").bind(crypto.randomUUID(), me.id, mode.id, proof, now()).run();
  } catch { throw new HttpError(409, 'You already submitted this mode'); }
  return json(env, { ok: true });
}

async function serveImage(env, key) {
  if (!/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(key)) throw new HttpError(404, 'Not found');
  const obj = await env.IMAGES.get(key);
  if (!obj) throw new HttpError(404, 'Not found');
  return new Response(obj.body, { headers: {
    'Content-Type': obj.httpMetadata?.contentType || 'application/octet-stream',
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': '*'
  } });
}

/* ---------- router ---------- */
async function handle(req, env) {
  const url = new URL(req.url), p = url.pathname, m = req.method;
  if (!env.JWT_SECRET) throw new HttpError(500, 'Server is not configured (JWT_SECRET missing)');
  if (m === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(env) });
  if (m === 'GET' && p.startsWith('/img/')) return serveImage(env, p.slice(5));
  if (m === 'GET' && p === '/auth/discord') return discordStart(env, url);
  if (m === 'GET' && p === '/auth/discord/callback') return discordCallback(req, env, url);
  const me = await getUser(req, env);
  if (m === 'POST' && p === '/auth/admin') return adminLogin(req, env, me);
  if (m === 'GET' && p === '/api/data') return json(env, await getData(env, me));
  if (m === 'POST' && p === '/api/completions') return submitCompletion(req, env, me);
  if (p.startsWith('/api/admin/')) {
    if (me?.role !== 'admin') throw new HttpError(403, 'Admins only');
    return adminRoute(req, env, url);
  }
  throw new HttpError(404, 'Not found');
}

export default {
  async fetch(req, env) {
    try { return await handle(req, env); }
    catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (!(e instanceof HttpError)) console.error(e);
      try { return json(env, { error: e instanceof HttpError ? e.message : 'Server error' }, status); }
      catch { return new Response('Server error', { status: 500 }); }
    }
  }
};
