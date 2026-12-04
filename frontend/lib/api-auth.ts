// Verifikasi Firebase ID token di API route.
// Mode development tanpa token diizinkan (untuk pratinjau lokal), sama seperti /api/ai-recommendations.
import type { NextApiRequest, NextApiResponse } from 'next';

export interface ApiUser {
  uid: string;
  email?: string;
}

// Mengembalikan user, 'dev' bila development tanpa token, atau null (respons 401 sudah dikirim).
export async function requireUser(req: NextApiRequest, res: NextApiResponse): Promise<ApiUser | 'dev' | null> {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    if (process.env.NODE_ENV === 'development') return 'dev';
    res.status(401).json({ error: 'Silakan login terlebih dahulu.' });
    return null;
  }
  try {
    const { initAdmin } = await import('./firebase-admin');
    const admin = initAdmin();
    const decoded = await admin.auth().verifyIdToken(header.slice(7));
    return { uid: decoded.uid, email: decoded.email };
  } catch (e) {
    res.status(401).json({ error: 'Sesi tidak valid. Silakan login ulang.' });
    return null;
  }
}
