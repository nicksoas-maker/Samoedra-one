export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    };

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (url.pathname === '/api/sync-invoices' && request.method === 'POST') {
      // Tolak sinkronisasi jika secret belum dipasang; jangan biarkan endpoint terbuka.
      if (!env.SYNC_SECRET) {
        return new Response(JSON.stringify({ error: 'SYNC_SECRET belum dikonfigurasi di Cloudflare Worker' }), {
          status: 503,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      const auth = request.headers.get('Authorization') || '';
      if (auth !== `Bearer ${env.SYNC_SECRET}`) {
        return new Response(JSON.stringify({ error: 'Token sinkronisasi tidak cocok' }), {
          status: 401,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
      if (!env.REMINDER_KV) {
        return new Response(JSON.stringify({ error: 'Penyimpanan KV belum dikonfigurasi untuk lingkungan ini' }), {
          status: 503,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const payload = await request.json().catch(() => null);
      if (!payload || !Array.isArray(payload.invoices)) {
        return new Response(JSON.stringify({ error: 'Payload tidak valid' }), {
          status: 400,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }

      const state = {
        ownerWaPhone: normalizePhone(payload.ownerWaPhone || ''),
        recipients: Array.isArray(payload.recipients) ? payload.recipients.map((item) => {
          const r = item && typeof item === 'object' ? item : {};
          return { name: String(r.name || 'Penerima'), phone: normalizePhone(r.phone || '') };
        }).filter((r) => r.phone) : [],
        reminderEnabled: payload.reminderEnabled !== false,
        syncedAt: payload.syncedAt || new Date().toISOString(),
        suppliers: Array.isArray(payload.suppliers) ? payload.suppliers : [],
        invoices: payload.invoices
      };

      await env.REMINDER_KV.put('SAMOEDRA_STATE', JSON.stringify(state));

      return new Response(JSON.stringify({
        ok: true,
        invoiceCount: state.invoices.length,
        syncedAt: state.syncedAt
      }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response('SAMOEDRA ONE Reminder Worker aktif.', {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'text/plain; charset=utf-8' }
    });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledReminders(env).catch((err) => {
      console.error('Proses pengingat terjadwal gagal:', err?.message || err);
    }));
  }
};

function normalizePhone(raw) {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0')) digits = '62' + digits.slice(1);
  else if (digits.startsWith('8')) digits = '62' + digits;
  else if (!digits.startsWith('62')) digits = '62' + digits;
  if (digits.length < 10 || digits.length > 15) return '';
  return digits;
}

function todayWibIso() {
  // Hitung tanggal kalender WIB (UTC+7)
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

function diffDaysIso(todayIso, dueIso) {
  if (!dueIso || !/^\d{4}-\d{2}-\d{2}$/.test(dueIso)) return 9999;
  const [ty, tm, td] = todayIso.split('-').map(Number);
  const [dy, dm, dd] = dueIso.split('-').map(Number);
  return Math.round((Date.UTC(dy, dm - 1, dd) - Date.UTC(ty, tm - 1, td)) / 86400000);
}

function formatIndoDate(isoDate) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate || '-';
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return new Intl.DateTimeFormat('id-ID', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(dt);
}

function formatRupiah(amount) {
  return 'Rp' + Math.round(Number(amount) || 0).toLocaleString('id-ID');
}

async function runScheduledReminders(env) {
  if (!env.REMINDER_KV) {
    console.error('Binding REMINDER_KV belum dikonfigurasi; pengingat otomatis dilewati.');
    return;
  }
  if (!env.WHATSAPP_TOKEN || !env.WHATSAPP_PHONE_NUMBER_ID) {
    console.log('Kredensial WhatsApp Cloud API belum diatur di secret Worker.');
    return;
  }
  // Pengingat terjadwal adalah pesan bisnis proaktif. Gunakan template Meta
  // yang telah disetujui; jangan kirim free-form text di luar jendela 24 jam.
  if (!env.WHATSAPP_TEMPLATE_NAME) {
    console.error('WHATSAPP_TEMPLATE_NAME belum diatur. Pengingat otomatis dilewati sampai template Meta disetujui dan dikonfigurasi.');
    return;
  }

  const raw = await env.REMINDER_KV.get('SAMOEDRA_STATE', { type: 'json' });
  if (!raw || raw.reminderEnabled === false) return;

  const recipients = [
    ...(raw.ownerWaPhone ? [{ name: 'Pemilik', phone: normalizePhone(raw.ownerWaPhone) }] : []),
    ...(Array.isArray(raw.recipients) ? raw.recipients : [])
  ];
  const uniqueRecipients = [...new Map(recipients.filter((r) => r.phone).map((r) => [r.phone, r])).values()];
  const validRecipients = uniqueRecipients;
  if (!validRecipients.length) return;

  const todayStr = todayWibIso();
  const suppliers = Array.isArray(raw.suppliers) ? raw.suppliers : [];
  const invoices = Array.isArray(raw.invoices) ? raw.invoices : [];
  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));

  for (const inv of invoices) {
    const total = Number(inv.total || 0);
    const paid = Number(inv.paidAmount || 0);
    const remaining = total - paid;

    // 4. Pengingat otomatis berhenti ketika tagihan sudah lunas
    if (remaining <= 0 || inv.status === 'paid') continue;

    const daysLeft = diffDaysIso(todayStr, inv.dueDate);
    // 1. H-3, 2. Hari jatuh tempo (0), 3. Setiap hari untuk tagihan terlambat (< 0)
    const shouldRemind = daysLeft === 3 || daysLeft === 0 || daysLeft < 0;
    if (!shouldRemind) continue;

    const statusLabel = daysLeft < 0
      ? `TERLAMBAT ${Math.abs(daysLeft)} HARI`
      : daysLeft === 0
      ? 'JATUH TEMPO HARI INI'
      : 'SEGERA JATUH TEMPO';

    // Cegah pesan ganda untuk tagihan, tanggal pengingat, dan sisa tagihan yang sama
    const supplier = supplierMap.get(inv.supplierId);
    // Template Meta yang disetujui harus memiliki 7 parameter body sesuai urutan ini.
    const templateParameters = [
      supplier?.name || 'Supplier',
      inv.invoiceNumber || '-',
      formatIndoDate(inv.dueDate),
      formatRupiah(total),
      formatRupiah(paid),
      formatRupiah(remaining),
      statusLabel
    ];

    for (const recipient of validRecipients) {
      const dedupKey = `REM_SENT:${inv.id}:${todayStr}:${remaining}:${recipient.phone}`;
      const alreadySent = await env.REMINDER_KV.get(dedupKey);
      if (alreadySent) continue;
      try {
        const waRes = await fetch(`https://graph.facebook.com/v21.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${env.WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: recipient.phone,
            type: 'template',
            template: {
              name: env.WHATSAPP_TEMPLATE_NAME,
              language: { code: env.WHATSAPP_TEMPLATE_LANGUAGE || 'id' },
              components: [{
                type: 'body',
                parameters: templateParameters.map((value) => ({ type: 'text', text: String(value) }))
              }]
            }
          })
        });
        if (waRes.ok) {
          await env.REMINDER_KV.put(dedupKey, new Date().toISOString(), { expirationTtl: 60 * 60 * 24 * 60 });
        } else {
          const errTxt = await waRes.text();
          console.error('Gagal mengirim WhatsApp Cloud API ke', recipient.phone.slice(-4), ':', waRes.status, errTxt);
        }
      } catch (err) {
        // Kegagalan jaringan satu penerima tidak boleh menghentikan penerima lainnya.
        console.error('Gangguan pengiriman WhatsApp ke nomor akhir', recipient.phone.slice(-4), err?.message || err);
      }
    }
  }
}
