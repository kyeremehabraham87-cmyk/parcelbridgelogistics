import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { quote, type Rate } from '../src/pricing';
import { matches, validSignature } from '../src/paystack';

const from = new Date('2020-01-01');
const rates: Rate[] = [ // TEST DATA ONLY, not business rates
  { type: 'PICKUP', originZoneId: 'a', amountPesewas: 2000, effectiveFrom: from },
  { type: 'DELIVERY', destZoneId: 'b', amountPesewas: 3500, effectiveFrom: from },
];
const zones = new Set(['a', 'b']);
const total = (service: 'COLLECT'|'DROPOFF') => {
  const q = quote({ service, originZoneId: 'a', destZoneId: 'b' }, rates, zones);
  return q.available ? q.totalPesewas : null;
};
test('pricing', () => { assert.equal(total('COLLECT'), 5500); assert.equal(total('DROPOFF'), 3500); });
test('missing route is not priced', () => assert.equal(quote({ service: 'COLLECT', originZoneId: 'b', destZoneId: 'a' }, rates, zones).available, false));
test('payment checks', () => {
  const p = { reference: 'r', amountPesewas: 5500 };
  assert.ok(matches({ status: 'success', currency: 'GHS', amount: 5500, reference: 'r' }, p));
  assert.ok(!matches({ status: 'success', currency: 'GHS', amount: 100, reference: 'r' }, p));
  const raw = Buffer.from('{}');
  assert.ok(validSignature(raw, createHmac('sha512', 'k').update(raw).digest('hex'), 'k'));
  assert.ok(!validSignature(raw, 'bad', 'k'));
});
