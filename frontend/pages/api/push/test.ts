// POST /api/push/test  { subscription }  -> kirim satu notifikasi uji ke browser pemanggil.
import type { NextApiRequest, NextApiResponse } from 'next';
import { pushConfigured, sendPush } from '../../../lib/push-server';
import { requireUser } from '../../../lib/api-auth';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });
  }
  const user = await requireUser(req, res);
  if (user === null) return;
  if (!pushConfigured()) return res.status(503).json({ error: 'Kunci VAPID belum diisi di server.' });

  const sub = req.body?.subscription;
  if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) return res.status(400).json({ error: 'subscription tidak valid' });

  const result = await sendPush(sub, {
    title: '🌱 Notifikasi ATAMAGRI-GH aktif',
    body: 'Anda akan menerima peringatan bila kondisi green house keluar dari rentang ideal tanaman.',
    tag: 'gh-test',
  });
  if (result !== 'ok') return res.status(502).json({ error: 'Layanan push menolak notifikasi.' });
  return res.status(200).json({ ok: true });
}
