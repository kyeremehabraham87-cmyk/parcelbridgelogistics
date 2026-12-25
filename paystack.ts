import { createHmac, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

export const secretKey = () => process.env.PAYSTACK_MODE === 'live'
  ? process.env.PAYSTACK_LIVE_SECRET_KEY : process.env.PAYSTACK_TEST_SECRET_KEY;

export function validSignature(raw: Buffer, signature: string, key: string) {
  const expected = Buffer.from(createHmac('sha512', key).update(raw).digest('hex'));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

type Tx = { status: string; amount: number; currency: string; reference: string };
export const matches = (tx: Tx, p: { reference: string; amountPesewas: number }) =>
  tx.status === 'success' && tx.currency === 'GHS' && tx.amount === p.amountPesewas && tx.reference === p.reference;

/** Verifies with Paystack, then confirms once, however often it is called. */
export async function confirmPayment(db: PrismaClient, reference: string) {
  const payment = await db.payment.findUnique({ where: { reference } });
  if (!payment) return false;
  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    { headers: { Authorization: `Bearer ${secretKey()}` }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Paystack verify failed: ${res.status}`);
  const { data } = await res.json() as { data: Tx };
  if (!matches(data, payment)) return false;
  await db.$transaction(async t => {
    const paid = await t.payment.updateMany({ where: { id: payment.id, status: { in: ['PENDING', 'FAILED'] } },
      data: { status: 'SUCCESS', paidAt: new Date(), receiptNumber: `PB-${reference}` } });
    if (!paid.count) return;
    const moved = await t.order.updateMany({ where: { id: payment.orderId, status: 'AWAITING_PAYMENT' }, data: { status: 'PAYMENT_CONFIRMED' } });
    if (moved.count) await t.statusHistory.create({ data: { orderId: payment.orderId, status: 'PAYMENT_CONFIRMED', note: 'Verified with Paystack' } });
  });
  return true;
}
