export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });

    const audit = async (actor, action, target, details) => {
      try {
        await env.DB.prepare('INSERT INTO audit_log (ts, user_id, action, target, details) VALUES (?, ?, ?, ?, ?)')
          .bind(new Date().toISOString().replace('T', ' ').slice(0, 19), actor || 'SYSTEM', action, target || '', details || '').run();
      } catch (_) {}
    };

    try {
      if (url.pathname === '/api/portal/state' && request.method === 'GET') {
        const [retR, entR, giftR, winR, giftPoolR, payR, audR] = await Promise.all([
          env.DB.prepare('SELECT * FROM retailers').all(),
          env.DB.prepare('SELECT * FROM daily_sales ORDER BY sale_date DESC, entry_id DESC').all(),
          env.DB.prepare('SELECT * FROM offer_gift_status').all(),
          env.DB.prepare('SELECT * FROM lottery_winners ORDER BY draw_date ASC').all(),
          env.DB.prepare('SELECT * FROM lottery_gifts').all(),
          env.DB.prepare('SELECT * FROM incentive_payouts ORDER BY payout_date ASC').all(),
          env.DB.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 60').all()
        ]);

        const retailers = (retR.results || []).map((r, i) => ({
          rowIndex: 5 + i,
          sl: i + 1,
          id: r.retailer_id || '',
          dsr: r.dsr || '',
          name: r.name || '',
          market: r.market || '',
          owner: r.owner || '',
          bkash: r.bkash || '',
          target: Number(r.target) || 0,
          photoUrl: r.photo_url || '',
          lookupKey: r.lookup_key || `${r.name} [${r.dsr} - ${r.retailer_id || 'NO-ID'}]`
        }));

        const entries = (entR.results || []).map(e => ({
          id: e.entry_id,
          date: e.sale_date,
          lookupKey: e.retailer_key,
          retailerId: e.retailer_id || '',
          dsr: e.dsr || '',
          retailerName: e.retailer_name || '',
          market: e.market || '',
          qty: Number(e.sale_pcs) || 0,
          saleAmount: Number(e.sale_amount) || 0,
          cashPaid: Number(e.cash_paid) || 0,
          invoiceNo: e.invoice_no || '',
          status: e.status || 'Approved',
          enteredBy: e.entered_by || '',
          approvedBy: e.approved_by || '',
          note: e.note || ''
        }));

        const gifts = {};
        (giftR.results || []).forEach(g => {
          gifts[g.retailer_key] = {
            delivered: g.status === 'Delivered',
            date: g.delivery_date || '',
            note: g.receiver_note || '',
            updatedBy: g.updated_by || ''
          };
        });

        const dec31Gifts = {
          '180': { slab: '180', label: '৪র্থ স্ল্যাব (১৮০ পিস)', name: '১৮০ পিস এক্সক্লুসিভ মেগা গিফট', photo: '' },
          '90':  { slab: '90',  label: '৩য় স্ল্যাব (৯০ পিস)',  name: '৯০ পিস এক্সক্লুসিভ গিফট',  photo: '' },
          '45':  { slab: '45',  label: '২য় স্ল্যাব (৪৫ পিস)',  name: '৪৫ পিস এক্সক্লুসিভ গিফট',  photo: '' },
          '25':  { slab: '25',  label: '১ম স্ল্যাব (২৫ পিস)',  name: '২৫ পিস এক্সক্লুসিভ গিফট',  photo: '' }
        };
        const giftItems = [];
        (giftPoolR.results || []).forEach(g => {
          if (String(g.id || '').startsWith('DEC31-')) {
            const k = String(g.id).replace('DEC31-', '');
            if (dec31Gifts[k]) { dec31Gifts[k].name = g.name || dec31Gifts[k].name; dec31Gifts[k].photo = g.photo_url || ''; }
          } else {
            giftItems.push({ id: g.id, name: g.name, qty: Number(g.qty) || 0, photo: g.photo_url || '' });
          }
        });

        const winners = (winR.results || []).map(w => ({
          date: w.draw_date,
          month: w.month_str || String(w.draw_date || '').slice(0, 7),
          tier: w.tier_label || '',
          lookupKey: w.lookup_key,
          dsr: w.dsr,
          retailerName: w.retailer_name,
          market: w.market || '',
          qualifiedQty: Number(w.qualified_qty) || 0,
          prize: w.prize || '',
          retailerPhoto: w.retailer_photo || '',
          giftPhoto: w.gift_photo || '',
          status: w.status || 'Selected',
          updatedBy: w.updated_by || '',
          deliveryPhoto: w.delivery_photo || ''
        }));

        const payouts = (payR.results || []).map(p => ({
          id: p.payout_id, date: p.payout_date, recipient: p.recipient,
          amount: Number(p.amount) || 0, paidBy: p.paid_by || '', note: p.note || ''
        }));

        const audits = (audR.results || []).map(a => ({
          time: a.ts, actor: a.user_id, action: a.action, target: a.target, details: a.details
        }));

        return Response.json({ retailers, entries, gifts, winners, giftItems, dec31Gifts, payouts, audits }, { headers: cors });
      }

      if (url.pathname === '/api/portal/sync-all' && request.method === 'POST') {
        const b = await request.json();
        const actor = b.actor || 'ADMIN';
        if (Array.isArray(b.retailers) && b.retailers.length) {
          const stmt = env.DB.prepare(`
            INSERT INTO retailers (lookup_key, retailer_id, dsr, name, market, owner, bkash, target, approved_sold, sale_amount, cash_paid, due_amount, photo_url)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?)
            ON CONFLICT(lookup_key) DO UPDATE SET
              retailer_id = excluded.retailer_id,
              dsr = excluded.dsr,
              name = excluded.name,
              market = excluded.market,
              owner = excluded.owner,
              bkash = excluded.bkash,
              target = excluded.target,
              photo_url = CASE WHEN excluded.photo_url != '' THEN excluded.photo_url ELSE retailers.photo_url END
          `);
          const batch = b.retailers.map(r => stmt.bind(
            r.lookupKey || `${r.name} [${r.dsr} - ${r.id || 'NO-ID'}]`,
            r.id || '', String(r.dsr || '').trim(), r.name || '', r.market || '',
            r.owner || '', r.bkash || '', Number(r.target) || 0, r.photoUrl || ''
          ));
          for (let i = 0; i < batch.length; i += 50) await env.DB.batch(batch.slice(i, i + 50));
        }

        if (Array.isArray(b.entries) && b.entries.length) {
          const eStmt = env.DB.prepare(`
            INSERT INTO daily_sales (entry_id, sale_date, retailer_key, retailer_id, dsr, retailer_name, market, sale_pcs, sale_amount, cash_paid, invoice_no, status, entered_by, approved_by, note)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(entry_id) DO UPDATE SET status = excluded.status, approved_by = excluded.approved_by
          `);
          const eBatch = b.entries.map(e => eStmt.bind(
            e.id, e.date, e.lookupKey, e.retailerId || '', e.dsr || '', e.retailerName || '',
            e.market || '', Number(e.qty) || 0, Number(e.saleAmount) || 0, Number(e.cashPaid) || 0,
            e.invoiceNo || '', e.status || 'Approved', e.enteredBy || '', e.approvedBy || '', e.note || ''
          ));
          for (let i = 0; i < eBatch.length; i += 50) await env.DB.batch(eBatch.slice(i, i + 50));
        }

        await audit(actor, 'PORTAL_SYNC', 'D1', `Retailers: ${(b.retailers || []).length}, Entries: ${(b.entries || []).length}`);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/entry/save' && request.method === 'POST') {
        const p = await request.json();
        const actorUpper = String(p.enteredBy || '').trim().toUpperCase();
        if (!['ADMIN', 'MAMUN', 'CHANDAN'].includes(actorUpper)) {
          return Response.json({ error: 'SR accounts are locked from submitting Sale, Qty, or Cash entries. Admin only.' }, { status: 403, headers: cors });
        }
        await env.DB.prepare(`
          INSERT INTO daily_sales (entry_id, sale_date, retailer_key, retailer_id, dsr, retailer_name, market, sale_pcs, sale_amount, cash_paid, invoice_no, status, entered_by, approved_by, note)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(p.id, p.date, p.lookupKey, p.retailerId || '', p.dsr, p.retailerName, p.market || '', Number(p.qty) || 0, Number(p.saleAmount) || 0, Number(p.cashPaid) || 0, p.invoiceNo || '', p.status || 'Pending', p.enteredBy || '', p.approvedBy || '', p.note || '').run();
        await audit(p.enteredBy || 'SR', 'SALE_ENTRY', `${p.invoiceNo} - ${p.retailerName}`, `${p.qty} Pcs, ৳${p.saleAmount}`);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/entry/status' && request.method === 'POST') {
        const b = await request.json();
        await env.DB.prepare('UPDATE daily_sales SET status = ?, approved_by = ? WHERE entry_id = ?').bind(b.status, b.adminId || 'ADMIN', b.entryId).run();
        await audit(b.adminId || 'ADMIN', 'ENTRY_' + String(b.status || '').toUpperCase(), b.entryId, `Status: ${b.status}`);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/retailer/upsert' && request.method === 'POST') {
        const b = await request.json();
        const item = b.item || {};
        const key = item.lookupKey || `${item.name} [${item.dsr} - ${item.id || 'NO-ID'}]`;
        await env.DB.prepare(`
          INSERT INTO retailers (lookup_key, retailer_id, dsr, name, market, owner, bkash, target, photo_url)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(lookup_key) DO UPDATE SET
            retailer_id = excluded.retailer_id, dsr = excluded.dsr, name = excluded.name,
            market = excluded.market, owner = excluded.owner, bkash = excluded.bkash,
            target = excluded.target, photo_url = CASE WHEN excluded.photo_url != '' THEN excluded.photo_url ELSE retailers.photo_url END
        `).bind(key, item.id || '', item.dsr || '', item.name || '', item.market || '', item.owner || '', item.bkash || '', Number(item.target) || 0, item.photoUrl || '').run();
        await audit(b.actor || 'ADMIN', 'UPSERT_RETAILER', key, `Target: ${Number(item.target) || 0}`);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/gift/status' && request.method === 'POST') {
        const b = await request.json();
        await env.DB.prepare(`
          INSERT INTO offer_gift_status (retailer_key, status, delivery_date, receiver_note, updated_by)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(retailer_key) DO UPDATE SET status = excluded.status, delivery_date = excluded.delivery_date, receiver_note = excluded.receiver_note, updated_by = excluded.updated_by
        `).bind(b.lookupKey, b.delivered ? 'Delivered' : 'Pending', b.date || '', b.note || '', b.updatedBy || 'ADMIN').run();
        await audit(b.updatedBy || 'ADMIN', 'GIFT_STATUS', b.lookupKey, b.delivered ? 'Delivered' : 'Pending');
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/payout/save' && request.method === 'POST') {
        const b = await request.json();
        const p = b.payout || {};
        await env.DB.prepare('INSERT INTO incentive_payouts (payout_id, payout_date, recipient, amount, paid_by, note) VALUES (?, ?, ?, ?, ?, ?)').bind(p.id, p.date, p.recipient, Number(p.amount) || 0, p.paidBy || 'ADMIN', p.note || '').run();
        await audit(p.paidBy || 'ADMIN', 'INCENTIVE_PAYOUT', p.recipient, `৳${p.amount}`);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/lottery/winner' && request.method === 'POST') {
        const b = await request.json();
        const w = b.winner || {};
        const d = String(w.date || '').slice(0, 10);
        const id = d === '2026-12-31' ? `${d}-${w.lookupKey}` : d;
        const prizeWithTier = (w.tier && !String(w.prize || '').startsWith('[')) ? `[${w.tier}] ${w.prize}` : (w.prize || 'ডিসেম্বর ধামাকা লটারি গিফট');
        await env.DB.prepare(`
          INSERT INTO lottery_winners (id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name, market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            lookup_key = excluded.lookup_key, dsr = excluded.dsr, retailer_name = excluded.retailer_name,
            market = excluded.market, qualified_qty = excluded.qualified_qty, prize = excluded.prize,
            retailer_photo = excluded.retailer_photo, gift_photo = excluded.gift_photo,
            delivery_photo = excluded.delivery_photo, status = excluded.status, updated_by = excluded.updated_by
        `).bind(id, d, d.slice(0, 7), w.tier || '', w.lookupKey, w.dsr, w.retailerName, w.market || '', Number(w.qualifiedQty) || 0, prizeWithTier, w.retailerPhoto || '', w.giftPhoto || '', w.deliveryPhoto || '', w.status || 'Selected', b.actor || 'ADMIN').run();
        await audit(b.actor || 'ADMIN', 'LOTTERY_SAVE', `${d} - ${w.retailerName}`, prizeWithTier);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/lottery/gifts/pool' && request.method === 'POST') {
        const b = await request.json();
        const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
        await env.DB.prepare("DELETE FROM lottery_gifts WHERE id NOT LIKE 'DEC31-%'").run();
        const batch = (b.giftItems || []).map(g => env.DB.prepare('INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at) VALUES (?, \'\', ?, ?, ?, ?, ?)').bind(g.id || ('GIFT-' + Date.now()), g.name, Number(g.qty) || 0, g.photo || '', b.actor || 'ADMIN', nowStr));
        if (batch.length) await env.DB.batch(batch);
        return Response.json({ success: true }, { headers: cors });
      }

      if (url.pathname === '/api/lottery/gifts/dec31' && request.method === 'POST') {
        const b = await request.json();
        const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const batch = ['180', '90', '45', '25'].map(s => {
          const item = (b.dec31Gifts && b.dec31Gifts[s]) || {};
          return env.DB.prepare(`
            INSERT INTO lottery_gifts (id, slab_key, name, qty, photo_url, updated_by, updated_at)
            VALUES (?, ?, ?, 1, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, photo_url = excluded.photo_url, updated_by = excluded.updated_by, updated_at = excluded.updated_at
          `).bind('DEC31-' + s, s, item.name || (s + ' Pcs Exclusive Gift'), item.photo || '', b.actor || 'ADMIN', nowStr);
        });
        await env.DB.batch(batch);
        return Response.json({ success: true }, { headers: cors });
      }

      return new Response('Mohammadia Digital Cloudflare API Active', { headers: cors });
    } catch (err) {
      return Response.json({ error: err.message || 'Error' }, { status: 500, headers: cors });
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

    const existing = await env.DB.prepare('SELECT id FROM lottery_winners WHERE draw_date = ?').bind(todayStr).first();
    if (existing) return;

    const wonRows = await env.DB.prepare("SELECT lookup_key FROM lottery_winners WHERE draw_date != '2026-12-31' AND month_str = ?").bind(monthStr).all();
    const wonSet = new Set((wonRows.results || []).map(r => r.lookup_key));

    const salesRows = await env.DB.prepare("SELECT retailer_key, sale_pcs FROM daily_sales WHERE status = 'Approved' AND sale_date LIKE ?").bind(monthStr + '%').all();
    const qtyMap = {};
    (salesRows.results || []).forEach(s => { qtyMap[s.retailer_key] = (qtyMap[s.retailer_key] || 0) + (Number(s.sale_pcs) || 0); });

    const retRows = await env.DB.prepare('SELECT * FROM retailers').all();
    const pool = (retRows.results || []).map(r => ({ ...r, monthQty: qtyMap[r.lookup_key] || 0 })).filter(r => r.monthQty >= 5 && !wonSet.has(r.lookup_key));
    if (!pool.length) return;

    const picked = pool[Math.floor(Math.random() * pool.length)];
    await env.DB.prepare(`
      INSERT INTO lottery_winners (id, draw_date, month_str, tier_label, lookup_key, dsr, retailer_name, market, qualified_qty, prize, retailer_photo, gift_photo, delivery_photo, status, updated_by)
      VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, 'ডিসেম্বর ধামাকা লটারি গিফট', ?, '', '', 'Selected', 'CF-CRON (11:31-11:59)')
    `).bind(todayStr, todayStr, monthStr, picked.lookup_key, picked.dsr, picked.name, picked.market || '', picked.monthQty, picked.photo_url || '').run();
  }
};
