export default {
async fetch(request, env) {
const url = new URL(request.url);
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type'
};

if (request.method === 'OPTIONS') {
  return new Response(null, { headers: corsHeaders });
}

await env.DB.prepare(`
  CREATE TABLE IF NOT EXISTS srs (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT,
    area TEXT,
    active INTEGER DEFAULT 1
  )
`).run();

const existingCount = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM srs').first();
if (!existingCount || Number(existingCount.cnt) === 0) {
  const defaults = ['MILON', 'CHANDAN', 'MAMUN', 'HABIB', 'RANA', 'RUHUL'];
  const batch = defaults.map(code =>
    env.DB.prepare('INSERT OR IGNORE INTO srs (code, name, phone, area, active) VALUES (?, ?, "", "", 1)').bind(code, code)
  );
  await env.DB.batch(batch);
}

if (url.pathname === '/api/lottery/srs' && request.method === 'GET') {
  const res = await env.DB.prepare('SELECT * FROM srs ORDER BY code ASC').all();
  return Response.json({ srs: res.results || [] }, { headers: corsHeaders });
}

if (url.pathname === '/api/lottery/srs' && request.method === 'POST') {
  const body = await request.json();
  const list = Array.isArray(body.srs) ? body.srs : (body.sr ? [body.sr] : []);
  const stmt = env.DB.prepare(`
    INSERT INTO srs (code, name, phone, area, active)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(code) DO UPDATE SET
      name = COALESCE(NULLIF(excluded.name, ''), srs.name),
      phone = COALESCE(NULLIF(excluded.phone, ''), srs.phone),
      area = COALESCE(NULLIF(excluded.area, ''), srs.area),
      active = excluded.active
  `);
  const batch = list
    .map(s => String(s.code || s.name || '').trim().toUpperCase())
    .filter(Boolean)
    .map((code, idx) => {
      const item = list[idx] || {};
      return stmt.bind(
        code,
        String(item.name || code).trim(),
        String(item.phone || '').trim(),
        String(item.area || '').trim(),
        item.active === 0 ? 0 : 1
      );
    });
  if (batch.length) await env.DB.batch(batch);
  const updated = await env.DB.prepare('SELECT * FROM srs ORDER BY code ASC').all();
  return Response.json({ success: true, srs: updated.results || [] }, { headers: corsHeaders });
}

if (url.pathname === '/api/lottery/srs' && request.method === 'DELETE') {
  const code = String(url.searchParams.get('code') || '').trim().toUpperCase();
  if (code) {
    await env.DB.prepare('DELETE FROM srs WHERE code = ?').bind(code).run();
  }
  const updated = await env.DB.prepare('SELECT * FROM srs ORDER BY code ASC').all();
  return Response.json({ success: true, srs: updated.results || [] }, { headers: corsHeaders });
}

if (url.pathname === '/api/lottery/public' && request.method === 'GET') {
  const retailersRes = await env.DB.prepare('SELECT * FROM retailers ORDER BY dsr ASC, name ASC').all();
  const giftsRes = await env.DB.prepare('SELECT * FROM lottery_gifts').all();
  const winnersRes = await env.DB.prepare('SELECT * FROM lottery_winners ORDER BY draw_date DESC').all();
  const srsRes = await env.DB.prepare('SELECT * FROM srs ORDER BY code ASC').all();

  const dec31Gifts = {
    '180': { slab: '180', label: '৪র্থ স্ল্যাব (১৮০ পিস)', name: '১৮০ পিস এক্সক্লুসিভ মেগা গিফট', photo: '' },
    '90':  { slab: '90',  label: '৩য় স্ল্যাব (৯০ পিস)',  name: '৯০ পিস এক্সক্লুসিভ গিফট',  photo: '' },
    '45':  { slab: '45',  label: '২য় স্ল্যাব (৪৫ পিস)',  name: '৪৫ পিস এক্সক্লুসিভ গিফট',  photo: '' },
    '25':  { slab: '25',  label: '১ম স্ল্যাব (২৫ পিস)',  name: '২৫ পিস এক্সক্লুসিভ গিফট',  photo: '' }
  };

  (giftsRes.results || []).forEach(g => {
    if (g.id && String(g.id).startsWith('DEC31-')) {
      const k = String(g.id).replace('DEC31-', '');
      if (dec31Gifts[k]) {
        dec31Gifts[k].name = g.name || dec31Gifts[k].name;
        dec31Gifts[k].photo = g.photo_url || '';
      }
    }
  });

  return Response.json({
    retailers: retailersRes.results || [],
    srs: srsRes.results || [],
    giftItems: (giftsRes.results || []).filter(g => !String(g.id || '').startsWith('DEC31-')),
    dec31Gifts,
    winners: winnersRes.results || []
  }, { headers: corsHeaders });
}

if ((url.pathname === '/api/lottery/retailers/sync' || url.pathname === '/api/lottery/retailer/update') && request.method === 'POST') {
  const body = await request.json();
  const list = Array.isArray(body.retailers) ? body.retailers : (body.retailer ? [body.retailer] : []);
  const stmt = env.DB.prepare(`
    INSERT INTO retailers (
      lookup_key, retailer_id, dsr, name, market, owner, bkash, target, approved_sold, due_amount, photo_url
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(lookup_key) DO UPDATE SET
      retailer_id = COALESCE(NULLIF(excluded.retailer_id, ''), retailers.retailer_id),
      dsr = COALESCE(NULLIF(excluded.dsr, ''), retailers.dsr),
      name = COALESCE(NULLIF(excluded.name, ''), retailers.name),
      market = COALESCE(NULLIF(excluded.market, ''), retailers.market),
      owner = COALESCE(NULLIF(excluded.owner, ''), retailers.owner),
      bkash = COALESCE(NULLIF(excluded.bkash, ''), retailers.bkash),
      target = CASE WHEN excluded.target > 0 THEN excluded.target ELSE retailers.target END,
      approved_sold = excluded.approved_sold,
      due_amount = excluded.due_amount,
      photo_url = CASE WHEN excluded.photo_url != '' THEN excluded.photo_url ELSE retailers.photo_url END
  `);

  const batch = list.map(r => stmt.bind(
    r.lookup_key || `${r.name} [${r.dsr} - ${r.retailer_id || 'NO-ID'}]`,
    r.retailer_id || '',
    r.dsr || '',
    r.name || '',
    r.market || '',
    r.owner || '',
    r.bkash || '',
    Number(r.target) || 0,
    Number(r.approved_sold) || 0,
    Number(r.due_amount) || 0,
    r.photo_url || ''
  ));
  if (batch.length) await env.DB.batch(batch);
  return Response.json({ success: true, count: batch.length }, { headers: corsHeaders });
}

if (url.pathname === '/api/lottery/gifts' && request.method === 'POST') {
  const body = await request.json();
  const nowStr = new Date().toISOString();
  if (body.dec31Gifts) {
    const slabs = ['180', '90', '45', '25'];
    const batch = slabs.map(s => {
      const item = body.dec31Gifts[s] || {};
      return env.DB.prepare(`
        INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at)
        VALUES (?, ?, ?, 1, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          photo_url = excluded.photo_url,
          updated_by = excluded.updated_by,
          updated_at = excluded.updated_at
      `).bind(`DEC31-${s}`, s, item.name || `${s} Pcs Exclusive Gift`, item.photo || '', body.updated_by || 'ADMIN', nowStr);
    });
    await env.DB.batch(batch);
    return Response.json({ success: true }, { headers: corsHeaders });
  }

  if (Array.isArray(body.giftItems)) {
    await env.DB.prepare("DELETE FROM lottery_gifts WHERE id NOT LIKE 'DEC31-%'").run();
    const batch = body.giftItems.map(g => env.DB.prepare(`
      INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at)
      VALUES (?, '', ?, ?, ?, ?, ?)
    `).bind(g.id || `GIFT-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, g.name, Number(g.qty) || 1, g.photo || '', body.updated_by || 'ADMIN', nowStr));
    if (batch.length) await env.DB.batch(batch);
    return Response.json({ success: true }, { headers: corsHeaders });
  }
}

if (url.pathname === '/api/lottery/winner' && request.method === 'POST') {
  const body = await request.json();
  const id = body.id || (body.draw_date === '2026-12-31' ? `${body.draw_date}-${body.lookup_key}` : body.draw_date);
  await env.DB.prepare(`
    INSERT INTO lottery_winners (
      id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name,
      market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      lookup_key = excluded.lookup_key,
      dsr = excluded.dsr,
      retailer_name = excluded.retailer_name,
      market = excluded.market,
      qualified_qty = excluded.qualified_qty,
      prize = excluded.prize,
      retailer_photo = excluded.retailer_photo,
      gift_photo = excluded.gift_photo,
      delivery_photo = excluded.delivery_photo,
      status = excluded.status,
      updated_by = excluded.updated_by
  `).bind(
    id,
    body.draw_date,
    String(body.draw_date || '').slice(0, 7),
    body.tier_label || '',
    body.lookup_key,
    body.dsr,
    body.retailer_name,
    body.market || '',
    Number(body.qualified_qty) || 0,
    body.prize || 'ডিসেম্বর ধামাকা লটারি গিফট',
    body.retailer_photo || '',
    body.gift_photo || '',
    body.delivery_photo || '',
    body.status || 'Selected',
    body.updated_by || 'ADMIN'
  ).run();

  return Response.json({ success: true, id }, { headers: corsHeaders });
}

return new Response('Mohammadia Digital Cloudflare API Active', { headers: corsHeaders });
},

async scheduled(event, env, ctx) {
const nowDhaka = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka' }));
const hour = nowDhaka.getHours();
const minute = nowDhaka.getMinutes();
const todayStr = nowDhaka.toISOString().slice(0, 10);
const monthStr = todayStr.slice(0, 7);

if (monthStr !== '2026-12' || todayStr === '2026-12-31') return;
if (!(hour === 23 && minute >= 31 && minute <= 59)) return;

const existing = await env.DB.prepare('SELECT id FROM lottery_winners WHERE draw_date = ?').bind(todayStr).first();
if (existing) return;

const wonRows = await env.DB.prepare("SELECT lookup_key FROM lottery_winners WHERE draw_date != '2026-12-31' AND month_str = ?").bind(monthStr).all();
const wonSet = new Set((wonRows.results || []).map(r => r.lookup_key));

const eligRows = await env.DB.prepare('SELECT * FROM retailers WHERE approved_sold >= 5').all();
const pool = (eligRows.results || []).filter(r => !wonSet.has(r.lookup_key));
if (!pool.length) return;

const giftsRes = await env.DB.prepare("SELECT * FROM lottery_gifts WHERE id NOT LIKE 'DEC31-%'").all();
const giftList = giftsRes.results || [];
let pickedGift = { name: 'ডিসেম্বর ধামাকা লটারি গিফট', photo_url: '' };
if (giftList.length) {
  const dStart = new Date('2026-12-07T00:00:00');
  const dToday = new Date(todayStr + 'T00:00:00');
  const offset = Math.max(Math.floor((dToday - dStart) / 86400000), 0);
  let cursor = 0;
  for (const g of giftList) {
    const q = Math.max(Number(g.qty) || 0, 0);
    if (offset < cursor + q) { pickedGift = g; break; }
    cursor += q;
  }
}

const picked = pool[Math.floor(Math.random() * pool.length)];
await env.DB.prepare(`
  INSERT INTO lottery_winners (
    id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name,
    market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by
  ) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, '', 'Selected', 'CF-CRON (11:31-11:59)')
`).bind(
  todayStr,
  todayStr,
  monthStr,
  picked.lookup_key,
  picked.dsr,
  picked.name,
  picked.market || '',
  Number(picked.approved_sold) || 0,
  pickedGift.name,
  picked.photo_url || '',
  pickedGift.photo_url || ''
).run();
}
};