// Mohammadia Digital — Cloudflare Worker API
// Security model:
//  * Login is checked here on the server (PINs are stored hashed in D1, never sent to the page).
//  * Every API call except login, the user list for the login screen and the public lottery feed
//    must carry "Authorization: Bearer <token>". Who is acting comes from that token, never from the request body.
//  * SR accounts only ever receive their own retailers, entries, winners and payouts.

const ADMIN_ROLE = 'ADMIN';
const SESSION_DAYS = 30;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const PBKDF2_ITERATIONS = 100000;

// Used only once, to create the users table on a fresh database. Change these PINs from the portal (🔑 PINs).
const SEED_USERS = [
  { id: 'ADMIN',    role: 'ADMIN', dsr: 'ALL',   label: 'Main Admin',      pin: '1234' },
  { id: 'MAMUN',    role: 'ADMIN', dsr: 'ALL',   label: 'Mamun (Admin)',   pin: '5555' },
  { id: 'CHANDAN',  role: 'ADMIN', dsr: 'ALL',   label: 'Chandan (Admin)', pin: '6666' },
  { id: 'SR-MILON', role: 'SR',    dsr: 'MILON', label: 'MILON (SR)',      pin: '1111' },
  { id: 'SR-HABIB', role: 'SR',    dsr: 'HABIB', label: 'HABIB (SR)',      pin: '2222' },
  { id: 'SR-RANA',  role: 'SR',    dsr: 'RANA',  label: 'RANA (SR)',       pin: '3333' },
  { id: 'SR-RUHUL', role: 'SR',    dsr: 'RUHUL', label: 'RUHUL (SR)',      pin: '4444' }
];

const DEC31_DEFAULTS = () => ({
  '180': { slab: '180', label: '৪র্থ স্ল্যাব (১৮০ পিস)', name: '১৮০ পিস এক্সক্লুসিভ মেগা গিফট', photo: '' },
  '90':  { slab: '90',  label: '৩য় স্ল্যাব (৯০ পিস)',  name: '৯০ পিস এক্সক্লুসিভ গিফট',  photo: '' },
  '45':  { slab: '45',  label: '২য় স্ল্যাব (৪৫ পিস)',  name: '৪৫ পিস এক্সক্লুসিভ গিফট',  photo: '' },
  '25':  { slab: '25',  label: '১ম স্ল্যাব (২৫ পিস)',  name: '২৫ পিস এক্সক্লুসিভ গিফট',  photo: '' }
});

// ---------- crypto helpers ----------
const enc = new TextEncoder();
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const fromB64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const toHex = (buf) => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

async function pbkdf2(pin, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

async function hashPin(pin) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const bits = await pbkdf2(pin, salt, PBKDF2_ITERATIONS);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${toB64(salt)}$${toB64(bits)}`;
}

async function verifyPin(pin, stored) {
  const [scheme, iter, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2') return false;
  const bits = new Uint8Array(await pbkdf2(pin, fromB64(saltB64), Number(iter)));
  const want = fromB64(hashB64);
  if (bits.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ want[i];
  return diff === 0;
}

const sha256Hex = async (s) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

// ---------- auth tables ----------
let authReady = false;
async function ensureAuthTables(db) {
  if (authReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY, role TEXT NOT NULL, dsr TEXT NOT NULL, label TEXT,
      pin_hash TEXT NOT NULL, failed_count INTEGER DEFAULT 0, locked_until TEXT DEFAULT '', active INTEGER DEFAULT 1)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`),
    db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT, updated_by TEXT, updated_at TEXT)')
  ]);
  const cnt = await db.prepare('SELECT COUNT(*) AS n FROM users').first();
  if (!cnt || !cnt.n) {
    for (const u of SEED_USERS) {
      await db.prepare('INSERT OR IGNORE INTO users (user_id, role, dsr, label, pin_hash) VALUES (?, ?, ?, ?, ?)')
        .bind(u.id, u.role, u.dsr, u.label, await hashPin(u.pin)).run();
    }
  }
  authReady = true;
}

async function getSessionUser(request, db) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+([a-f0-9]{64})$/i);
  if (!m) return null;
  const row = await db.prepare(`
    SELECT u.user_id, u.role, u.dsr, u.label, s.expires_at FROM sessions s
    JOIN users u ON u.user_id = s.user_id WHERE s.token_hash = ? AND u.active = 1`).bind(await sha256Hex(m[1])).first();
  if (!row || row.expires_at < new Date().toISOString()) return null;
  return { id: row.user_id, role: row.role, dsr: row.dsr, label: row.label, isAdmin: row.role === ADMIN_ROLE };
}

// ---------- state ----------
async function buildState(db, user) {
  const sr = user.isAdmin ? null : user.dsr;
  const q = (sqlAll, sqlSr, ...binds) => (sr ? db.prepare(sqlSr).bind(sr, ...binds) : db.prepare(sqlAll)).all();
  const [retR, entR, giftR, winR, giftPoolR, payR, audR, setR] = await Promise.all([
    q('SELECT * FROM retailers', 'SELECT * FROM retailers WHERE dsr = ?'),
    q('SELECT * FROM daily_sales ORDER BY sale_date DESC, entry_id DESC', 'SELECT * FROM daily_sales WHERE dsr = ? ORDER BY sale_date DESC, entry_id DESC'),
    q('SELECT * FROM offer_gift_status', 'SELECT g.* FROM offer_gift_status g JOIN retailers r ON r.lookup_key = g.retailer_key WHERE r.dsr = ?'),
    q('SELECT * FROM lottery_winners ORDER BY draw_date ASC', 'SELECT * FROM lottery_winners WHERE dsr = ? ORDER BY draw_date ASC'),
    db.prepare('SELECT * FROM lottery_gifts').all(),
    q('SELECT * FROM incentive_payouts ORDER BY payout_date ASC', 'SELECT * FROM incentive_payouts WHERE recipient = ? ORDER BY payout_date ASC'),
    sr ? Promise.resolve({ results: [] }) : db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 60').all(),
    db.prepare('SELECT key, value FROM settings').all().catch(() => ({ results: [] }))
  ]);

  const retailers = (retR.results || []).map((r, i) => ({
    rowIndex: 5 + i, sl: i + 1, id: r.retailer_id || '', dsr: r.dsr || '', name: r.name || '',
    market: r.market || '', owner: r.owner || '', bkash: r.bkash || '', target: Number(r.target) || 0,
    photoUrl: r.photo_url || '', lookupKey: r.lookup_key || `${r.name} [${r.dsr} - ${r.retailer_id || 'NO-ID'}]`
  }));

  const entries = (entR.results || []).map(e => ({
    id: e.entry_id, date: e.sale_date, lookupKey: e.retailer_key, retailerId: e.retailer_id || '',
    dsr: e.dsr || '', retailerName: e.retailer_name || '', market: e.market || '',
    qty: Number(e.sale_pcs) || 0, saleAmount: Number(e.sale_amount) || 0, cashPaid: Number(e.cash_paid) || 0,
    invoiceNo: e.invoice_no || '', status: e.status || 'Approved', enteredBy: e.entered_by || '',
    approvedBy: e.approved_by || '', note: e.note || ''
  }));

  const gifts = {};
  (giftR.results || []).forEach(g => {
    gifts[g.retailer_key] = { delivered: g.status === 'Delivered', date: g.delivery_date || '', note: g.receiver_note || '', updatedBy: g.updated_by || '' };
  });

  const { giftItems, dec31Gifts } = splitGifts(giftPoolR.results);
  const winners = (winR.results || []).map(mapWinner);

  const payouts = (payR.results || []).map(p => ({
    id: p.payout_id, date: p.payout_date, recipient: p.recipient, amount: Number(p.amount) || 0, paidBy: p.paid_by || '', note: p.note || ''
  }));
  const audits = (audR.results || []).map(a => ({ time: a.ts, actor: a.user_id, action: a.action, target: a.target, details: a.details }));

  const settings = {};
  (setR.results || []).forEach(s => { try { settings[s.key] = JSON.parse(s.value); } catch (_) {} });
  if (sr && settings.cash_handovers) settings.cash_handovers = { [sr]: settings.cash_handovers[sr] || 0 };

  return { retailers, entries, gifts, winners, giftItems, dec31Gifts, payouts, audits, settings };
}

function splitGifts(rows) {
  const dec31Gifts = DEC31_DEFAULTS();
  const giftItems = [];
  (rows || []).forEach(g => {
    if (String(g.id || '').startsWith('DEC31-')) {
      const k = String(g.id).replace('DEC31-', '');
      if (dec31Gifts[k]) { dec31Gifts[k].name = g.name || dec31Gifts[k].name; dec31Gifts[k].photo = g.photo_url || ''; }
    } else {
      giftItems.push({ id: g.id, name: g.name, qty: Number(g.qty) || 0, photo: g.photo_url || '' });
    }
  });
  return { giftItems, dec31Gifts };
}

function mapWinner(w) {
  return {
    date: w.draw_date, month: w.month_str || String(w.draw_date || '').slice(0, 7), tier: w.tier_label || '',
    lookupKey: w.lookup_key, dsr: w.dsr, retailerName: w.retailer_name, market: w.market || '',
    qualifiedQty: Number(w.qualified_qty) || 0, prize: w.prize || '', retailerPhoto: w.retailer_photo || '',
    giftPhoto: w.gift_photo || '', status: w.status || 'Selected', updatedBy: w.updated_by || '', deliveryPhoto: w.delivery_photo || ''
  };
}

// ---------- main ----------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    if (!url.pathname.startsWith('/api/') && env.ASSETS) return env.ASSETS.fetch(request);

    const db = env.mohammadia_lottery_db_2026;
    const json = (obj, status = 200) => Response.json(obj, { status, headers: { ...cors, 'Cache-Control': 'no-store' } });
    const nowTs = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
    const audit = async (actor, action, target, details) => {
      try {
        await db.prepare('INSERT INTO audit_log (ts, user_id, action, target, details) VALUES (?, ?, ?, ?, ?)')
          .bind(nowTs(), actor || 'SYSTEM', action, target || '', details || '').run();
      } catch (_) {}
    };
    const path = url.pathname;
    const isPost = request.method === 'POST';

    try {
      await ensureAuthTables(db);

      // ===== Public: names for the login screen (no PINs) =====
      if (path === '/api/auth/users' && request.method === 'GET') {
        const r = await db.prepare('SELECT user_id, label FROM users WHERE active = 1 ORDER BY role, user_id').all();
        return json({ users: (r.results || []).map(u => ({ id: u.user_id, label: u.label })) });
      }

      // ===== Public: login =====
      if (path === '/api/auth/login' && isPost) {
        const b = await request.json().catch(() => ({}));
        const uid = String(b.userId || '').trim().toUpperCase();
        const pin = String(b.pin || '').trim();
        const u = await db.prepare('SELECT * FROM users WHERE user_id = ? AND active = 1').bind(uid).first();
        const nowIso = new Date().toISOString();
        if (u && u.locked_until && u.locked_until > nowIso) {
          const mins = Math.ceil((new Date(u.locked_until) - new Date()) / 60000);
          return json({ error: `Too many wrong PINs. Try again in ${mins} minute(s).` }, 429);
        }
        if (!u || !pin || !(await verifyPin(pin, u.pin_hash))) {
          if (u) {
            const failed = (Number(u.failed_count) || 0) + 1;
            const lock = failed >= MAX_FAILED_LOGINS ? new Date(Date.now() + LOCK_MINUTES * 60000).toISOString() : '';
            await db.prepare('UPDATE users SET failed_count = ?, locked_until = ? WHERE user_id = ?').bind(lock ? 0 : failed, lock, uid).run();
            if (lock) await audit(uid, 'LOGIN_LOCKED', uid, `${MAX_FAILED_LOGINS} wrong PINs`);
          }
          return json({ error: 'Wrong User ID or PIN' }, 401);
        }
        const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
        const token = toHex(tokenBytes);
        const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
        await db.batch([
          db.prepare("UPDATE users SET failed_count = 0, locked_until = '' WHERE user_id = ?").bind(uid),
          db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').bind(await sha256Hex(token), uid, nowIso, expires),
          db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(nowIso)
        ]);
        await audit(uid, 'LOGIN', uid, '');
        return json({ token, user: { id: u.user_id, role: u.role, dsr: u.dsr, label: u.label } });
      }

      // ===== Public: retailer lottery page (winners + gift names only) =====
      if (path === '/api/public/lottery' && request.method === 'GET') {
        const month = '2026-12';
        const [winR, giftR, eligR] = await Promise.all([
          db.prepare('SELECT * FROM lottery_winners ORDER BY draw_date ASC').all(),
          db.prepare("SELECT * FROM lottery_gifts WHERE id LIKE 'DEC31-%'").all(),
          db.prepare("SELECT COUNT(*) AS n FROM (SELECT retailer_key FROM daily_sales WHERE status = 'Approved' AND sale_date LIKE ? GROUP BY retailer_key HAVING SUM(sale_pcs) >= 5)").bind(month + '%').first()
        ]);
        const winners = (winR.results || []).map(mapWinner).map(w => ({
          date: w.date, tier: w.tier, dsr: w.dsr, retailerName: w.retailerName, market: w.market,
          qualifiedQty: w.qualifiedQty, prize: w.prize, retailerPhoto: w.retailerPhoto, giftPhoto: w.giftPhoto,
          deliveryPhoto: w.deliveryPhoto, status: w.status
        }));
        return json({ winners, dec31Gifts: splitGifts(giftR.results).dec31Gifts, eligibleCount: (eligR && eligR.n) || 0 });
      }

      // ===== Everything below needs a logged-in user =====
      const user = await getSessionUser(request, db);
      if (!user) return json({ error: 'Login required', code: 'AUTH' }, 401);
      const actor = user.id;
      const adminOnly = () => (user.isAdmin ? null : json({ error: 'Only Admin can do this.' }, 403));

      if (path === '/api/auth/logout' && isPost) {
        const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+(\S+)$/i);
        if (m) await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(m[1])).run();
        return json({ success: true });
      }

      if (path === '/api/auth/me' && request.method === 'GET') {
        return json({ user: { id: user.id, role: user.role, dsr: user.dsr, label: user.label } });
      }

      if (path === '/api/portal/state' && request.method === 'GET') {
        return json(await buildState(db, user));
      }

      // ----- Users & PINs (admin) -----
      if (path === '/api/users' && request.method === 'GET') {
        const deny = adminOnly(); if (deny) return deny;
        const r = await db.prepare('SELECT user_id, role, dsr, label, locked_until FROM users WHERE active = 1 ORDER BY role, user_id').all();
        return json({ users: (r.results || []).map(u => ({ id: u.user_id, role: u.role, dsr: u.dsr, label: u.label, locked: !!(u.locked_until && u.locked_until > new Date().toISOString()) })) });
      }

      if (path === '/api/users/pin' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const uid = String(b.userId || '').trim().toUpperCase();
        const newPin = String(b.newPin || '').trim();
        if (!/^\d{4,8}$/.test(newPin)) return json({ error: 'PIN must be 4 to 8 digits.' }, 400);
        const target = await db.prepare('SELECT user_id FROM users WHERE user_id = ?').bind(uid).first();
        if (!target) return json({ error: 'User not found' }, 404);
        await db.batch([
          db.prepare("UPDATE users SET pin_hash = ?, failed_count = 0, locked_until = '' WHERE user_id = ?").bind(await hashPin(newPin), uid),
          // Sign that user out everywhere (keeps the admin's own current session if they changed their own PIN)
          db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(uid, await sha256Hex((request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')))
        ]);
        await audit(actor, 'PIN_CHANGE', uid, 'PIN changed');
        return json({ success: true });
      }

      // ----- Settings (admin) -----
      if (path === '/api/settings/save' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        if (!['oil_stock_total', 'offer_slab_photos', 'cash_handovers'].includes(b.key)) return json({ error: 'Unknown setting' }, 400);
        await db.prepare(`
          INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        `).bind(b.key, JSON.stringify(b.value ?? null), actor, new Date().toISOString()).run();
        await audit(actor, 'SETTING_' + b.key.toUpperCase(), b.key, b.key === 'offer_slab_photos' ? 'Photos updated' : JSON.stringify(b.value).slice(0, 200));
        return json({ success: true });
      }

      // ----- Bulk sync (admin) -----
      if (path === '/api/portal/sync-all' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        if (Array.isArray(b.retailers) && b.retailers.length) {
          const stmt = db.prepare(`
            INSERT INTO retailers (lookup_key, retailer_id, dsr, name, market, owner, bkash, target, approved_sold, sale_amount, cash_paid, due_amount, photo_url)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)
            ON CONFLICT(lookup_key) DO UPDATE SET
              retailer_id = excluded.retailer_id, dsr = excluded.dsr, name = excluded.name, market = excluded.market,
              owner = excluded.owner, bkash = excluded.bkash, target = excluded.target,
              photo_url = CASE WHEN excluded.photo_url != '' THEN excluded.photo_url ELSE retailers.photo_url END
          `);
          const batch = b.retailers.map(r => stmt.bind(
            r.lookupKey || `${r.name} [${r.dsr} - ${r.id || 'NO-ID'}]`, r.id || '', String(r.dsr || '').trim(), r.name || '',
            r.market || '', r.owner || '', r.bkash || '', Number(r.target) || 0, r.photoUrl || ''
          ));
          for (let i = 0; i < batch.length; i += 50) await db.batch(batch.slice(i, i + 50));
        }
        if (Array.isArray(b.entries) && b.entries.length) {
          const eStmt = db.prepare(`
            INSERT INTO daily_sales (entry_id, sale_date, retailer_key, retailer_id, dsr, retailer_name, market, sale_pcs, sale_amount, cash_paid, invoice_no, status, entered_by, approved_by, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(entry_id) DO UPDATE SET status = excluded.status, approved_by = excluded.approved_by
          `);
          const eBatch = b.entries.map(e => eStmt.bind(
            e.id, e.date, e.lookupKey, e.retailerId || '', e.dsr || '', e.retailerName || '', e.market || '',
            Number(e.qty) || 0, Number(e.saleAmount) || 0, Number(e.cashPaid) || 0, e.invoiceNo || '',
            e.status || 'Approved', e.enteredBy || actor, e.approvedBy || actor, e.note || ''
          ));
          for (let i = 0; i < eBatch.length; i += 50) await db.batch(eBatch.slice(i, i + 50));
        }
        await audit(actor, 'PORTAL_SYNC', 'D1', `Retailers: ${(b.retailers || []).length}, Entries: ${(b.entries || []).length}`);
        return json({ success: true });
      }

      // ----- Sales entries (admin) -----
      if (path === '/api/entry/save' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const p = await request.json();
        await db.prepare(`
          INSERT INTO daily_sales (entry_id, sale_date, retailer_key, retailer_id, dsr, retailer_name, market, sale_pcs, sale_amount, cash_paid, invoice_no, status, entered_by, approved_by, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(p.id, p.date, p.lookupKey, p.retailerId || '', p.dsr, p.retailerName, p.market || '', Number(p.qty) || 0,
                Number(p.saleAmount) || 0, Number(p.cashPaid) || 0, p.invoiceNo || '', p.status || 'Approved', actor, actor, p.note || '').run();
        await audit(actor, 'SALE_ENTRY', `${p.invoiceNo} - ${p.retailerName}`, `${p.qty} Pcs, ৳${p.saleAmount}`);
        return json({ success: true });
      }

      if (path === '/api/entry/status' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        await db.prepare('UPDATE daily_sales SET status = ?, approved_by = ? WHERE entry_id = ?').bind(b.status, actor, b.entryId).run();
        await audit(actor, 'ENTRY_' + String(b.status || '').toUpperCase(), b.entryId, `Status: ${b.status}`);
        return json({ success: true });
      }

      if ((path === '/api/entry/update' || path === '/api/entry/delete') && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const old = await db.prepare('SELECT * FROM daily_sales WHERE entry_id = ?').bind(b.entryId).first();
        if (!old) return json({ error: 'Entry not found' }, 404);
        const oldInfo = `${old.sale_date} | ${old.invoice_no} | ${old.sale_pcs} Pcs | Sale ${old.sale_amount} | Paid ${old.cash_paid} | ${old.status}`;
        if (path === '/api/entry/delete') {
          await db.prepare('DELETE FROM daily_sales WHERE entry_id = ?').bind(b.entryId).run();
          await audit(actor, 'ENTRY_DELETE', `${b.entryId} - ${old.retailer_name}`, `Deleted: ${oldInfo}`);
          return json({ success: true });
        }
        const status = ['Approved', 'Pending', 'Rejected'].includes(b.status) ? b.status : old.status;
        await db.prepare(`
          UPDATE daily_sales SET sale_date = ?, invoice_no = ?, sale_pcs = ?, sale_amount = ?, cash_paid = ?, status = ?, note = ?, approved_by = ?
          WHERE entry_id = ?
        `).bind(b.date || old.sale_date, b.invoiceNo ?? old.invoice_no, Number(b.qty) || 0, Number(b.saleAmount) || 0,
                Number(b.cashPaid) || 0, status, b.note ?? old.note, actor, b.entryId).run();
        await audit(actor, 'ENTRY_EDIT', `${b.entryId} - ${old.retailer_name}`,
          `Before: ${oldInfo} -> After: ${b.date} | ${b.invoiceNo} | ${Number(b.qty) || 0} Pcs | Sale ${Number(b.saleAmount) || 0} | Paid ${Number(b.cashPaid) || 0} | ${status}`);
        return json({ success: true });
      }

      // ----- Retailers (admin) -----
      if (path === '/api/retailer/upsert' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const item = b.item || {};
        const key = item.lookupKey || `${item.name} [${item.dsr} - ${item.id || 'NO-ID'}]`;
        await db.prepare(`
          INSERT INTO retailers (lookup_key, retailer_id, dsr, name, market, owner, bkash, target, photo_url)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(lookup_key) DO UPDATE SET
            retailer_id = excluded.retailer_id, dsr = excluded.dsr, name = excluded.name,
            market = excluded.market, owner = excluded.owner, bkash = excluded.bkash,
            target = excluded.target, photo_url = CASE WHEN excluded.photo_url != '' THEN excluded.photo_url ELSE retailers.photo_url END
        `).bind(key, item.id || '', item.dsr || '', item.name || '', item.market || '', item.owner || '', item.bkash || '', Number(item.target) || 0, item.photoUrl || '').run();
        await audit(actor, 'UPSERT_RETAILER', key, `Target: ${Number(item.target) || 0}`);
        return json({ success: true });
      }

      // ----- Offer gift delivery (admin) -----
      if (path === '/api/gift/status' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        await db.prepare(`
          INSERT INTO offer_gift_status (retailer_key, status, delivery_date, receiver_note, updated_by)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(retailer_key) DO UPDATE SET status = excluded.status, delivery_date = excluded.delivery_date, receiver_note = excluded.receiver_note, updated_by = excluded.updated_by
        `).bind(b.lookupKey, b.delivered ? 'Delivered' : 'Pending', b.date || '', b.note || '', actor).run();
        await audit(actor, 'GIFT_STATUS', b.lookupKey, b.delivered ? 'Delivered' : 'Pending');
        return json({ success: true });
      }

      // ----- Incentive payouts (admin) -----
      if (path === '/api/payout/save' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const p = b.payout || {};
        await db.prepare('INSERT INTO incentive_payouts (payout_id, payout_date, recipient, amount, paid_by, note) VALUES (?, ?, ?, ?, ?, ?)')
          .bind(p.id, p.date, p.recipient, Number(p.amount) || 0, actor, p.note || '').run();
        await audit(actor, 'INCENTIVE_PAYOUT', p.recipient, `৳${p.amount}`);
        return json({ success: true });
      }

      // ----- Lottery winners (admin; SR may only mark delivery for their own winner) -----
      if (path === '/api/lottery/winner' && isPost) {
        const b = await request.json();
        const w = b.winner || {};
        const d = String(w.date || '').slice(0, 10);
        const id = d === '2026-12-31' ? `${d}-${w.lookupKey}` : d;

        if (!user.isAdmin) {
          const existing = await db.prepare('SELECT * FROM lottery_winners WHERE id = ?').bind(id).first();
          if (!existing || existing.dsr !== user.dsr) return json({ error: 'You can only update delivery for your own winners.' }, 403);
          await db.prepare("UPDATE lottery_winners SET status = 'Delivered', delivery_photo = ?, updated_by = ? WHERE id = ?")
            .bind(w.deliveryPhoto || existing.delivery_photo || '', actor, id).run();
          await audit(actor, 'LOTTERY_DELIVERED', `${d} - ${existing.retailer_name}`, existing.prize);
          return json({ success: true });
        }

        const prizeWithTier = (w.tier && !String(w.prize || '').startsWith('[')) ? `[${w.tier}] ${w.prize}` : (w.prize || 'ডিসেম্বর ধামাকা লটারি গিফট');
        await db.prepare(`
          INSERT INTO lottery_winners (id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name, market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            lookup_key = excluded.lookup_key, dsr = excluded.dsr, retailer_name = excluded.retailer_name,
            market = excluded.market, qualified_qty = excluded.qualified_qty, prize = excluded.prize,
            retailer_photo = excluded.retailer_photo, gift_photo = excluded.gift_photo,
            delivery_photo = excluded.delivery_photo, status = excluded.status, updated_by = excluded.updated_by
        `).bind(id, d, d.slice(0, 7), w.tier || '', w.lookupKey, w.dsr, w.retailerName, w.market || '', Number(w.qualifiedQty) || 0,
                prizeWithTier, w.retailerPhoto || '', w.giftPhoto || '', w.deliveryPhoto || '', w.status || 'Selected', actor).run();
        await audit(actor, 'LOTTERY_SAVE', `${d} - ${w.retailerName}`, prizeWithTier);
        return json({ success: true });
      }

      if (path === '/api/lottery/gifts/pool' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const nowStr = nowTs();
        await db.prepare("DELETE FROM lottery_gifts WHERE id NOT LIKE 'DEC31-%'").run();
        const batch = (b.giftItems || []).map(g => db.prepare("INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at) VALUES (?, '', ?, ?, ?, ?, ?)")
          .bind(g.id || ('GIFT-' + Date.now()), g.name, Number(g.qty) || 0, g.photo || '', actor, nowStr));
        if (batch.length) await db.batch(batch);
        return json({ success: true });
      }

      if (path === '/api/lottery/gifts/dec31' && isPost) {
        const deny = adminOnly(); if (deny) return deny;
        const b = await request.json();
        const nowStr = nowTs();
        const batch = ['180', '90', '45', '25'].map(s => {
          const item = (b.dec31Gifts && b.dec31Gifts[s]) || {};
          return db.prepare(`
            INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at)
            VALUES (?, ?, ?, 1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, photo_url = excluded.photo_url, updated_by = excluded.updated_by, updated_at = excluded.updated_at
          `).bind('DEC31-' + s, s, item.name || (s + ' Pcs Exclusive Gift'), item.photo || '', actor, nowStr);
        });
        await db.batch(batch);
        return json({ success: true });
      }

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      return json({ error: err.message || 'Error' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    const nowDhaka = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka' }));
    const hour = nowDhaka.getHours();
    const minute = nowDhaka.getMinutes();
    const todayStr = nowDhaka.toISOString().slice(0, 10);
    const monthStr = todayStr.slice(0, 7);
    if (monthStr !== '2026-12' || todayStr === '2026-12-31') return;
    if (!(hour === 23 && minute >= 31 && minute <= 59)) return;

    const existing = await env.mohammadia_lottery_db_2026.prepare('SELECT id FROM lottery_winners WHERE draw_date = ?').bind(todayStr).first();
    if (existing) return;

    const wonRows = await env.mohammadia_lottery_db_2026.prepare("SELECT lookup_key FROM lottery_winners WHERE draw_date != '2026-12-31' AND month_str = ?").bind(monthStr).all();
    const wonSet = new Set((wonRows.results || []).map(r => r.lookup_key));

    const salesRows = await env.mohammadia_lottery_db_2026.prepare("SELECT retailer_key, sale_pcs FROM daily_sales WHERE status = 'Approved' AND sale_date LIKE ?").bind(monthStr + '%').all();
    const qtyMap = {};
    (salesRows.results || []).forEach(s => { qtyMap[s.retailer_key] = (qtyMap[s.retailer_key] || 0) + (Number(s.sale_pcs) || 0); });

    const retRows = await env.mohammadia_lottery_db_2026.prepare('SELECT * FROM retailers').all();
    const pool = (retRows.results || []).map(r => ({ ...r, monthQty: qtyMap[r.lookup_key] || 0 })).filter(r => r.monthQty >= 5 && !wonSet.has(r.lookup_key));
    if (!pool.length) return;

    const picked = pool[Math.floor(Math.random() * pool.length)];
    await env.mohammadia_lottery_db_2026.prepare(`
      INSERT INTO lottery_winners (id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name, market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by)
      VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 'ডিসেম্বর ধামাকা লটারি গিফট', ?, '', '', 'Selected', 'CF-CRON (11:31-11:59)')
    `).bind(todayStr, todayStr, monthStr, picked.lookup_key, picked.dsr, picked.name, picked.market || '', picked.monthQty, picked.photo_url || '').run();
  }
};
