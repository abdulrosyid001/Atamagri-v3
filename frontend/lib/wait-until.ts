/**
 * Menjalankan pekerjaan setelah balasan terkirim di Vercel (mekanisme yang sama dengan paket @vercel/functions).
 * Mengembalikan undefined di luar Vercel; pemanggil harus menunggu pekerjaannya sendiri.
 */
export function vercelWaitUntil(): ((p: Promise<unknown>) => void) | undefined {
  const ctx = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.();
  return typeof ctx?.waitUntil === 'function' ? (p) => ctx.waitUntil(p) : undefined;
}
