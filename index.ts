import express from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { quote } from './pricing';
import { confirmPayment, secretKey, validSignature } from './paystack';

const db = new PrismaClient();
const app = express();
app.set('trust proxy', 1);
app.use(helmet());

// Raw body is required for the signature, so this comes before express.json()
app.post('/api/paystack/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  const key = secretKey();
  if (!key) return void res.sendStatus(503);
  if (!Buffer.isBuffer(req.body) || !validSignature(req.body, req.get('x-paystack-signature') ?? '', key)) return void res.sendStatus(401);
  try {
    const event = JSON.parse(req.body.toString());
    if (event.event === 'charge.success') await confirmPayment(db, event.data.reference);
    res.sendStatus(200);
  } catch { res.sendStatus(500); } // Paystack retries
});

app.use(express.json({ limit: '50kb' }));
// Lets the Blogger site call the public endpoints only
app.use(['/api/zones', '/api/quote', '/api/track', '/api/requests'], (req, res, next) => {
  if (process.env.SITE_ORIGIN) res.set({ 'Access-Control-Allow-Origin': process.env.SITE_ORIGIN, 'Access-Control-Allow-Headers': 'Content-Type' });
  if (req.method === 'OPTIONS') return void res.sendStatus(204);
  next();
});
app.get('/api/zones', rateLimit({ windowMs: 60000, limit: 60 }), async (_req, res) => {
  try {
    const zones = await db.zone.findMany({ where: { active: true, region: { active: true } }, include: { region: true } });
    res.json(zones.map(z => ({ id: z.id, name: z.name, region: z.region.name })));
  } catch { res.sendStatus(500); }
});
app.get('/api/track/:number', rateLimit({ windowMs: 60000, limit: 20 }), async (req, res) => {
  try {
    const request = await db.deliveryRequest.findUnique({ where: { reference: String(req.params.number).toUpperCase() }, select: { status: true, history: true } });
    if (request) return void res.json(request);
    const order = await db.order.findUnique({ where: { trackingNumber: String(req.params.number) },
      select: { status: true, history: { select: { status: true, createdAt: true }, orderBy: { createdAt: 'asc' } } } });
    if (!order) return void res.sendStatus(404);
    res.json(order);
  } catch { res.sendStatus(500); }
});
const body = z.object({ service: z.enum(['COLLECT', 'DROPOFF']), originZoneId: z.string(), destZoneId: z.string(), surcharges: z.array(z.string()).max(10).optional() });

app.post('/api/quote', rateLimit({ windowMs: 60000, limit: 60 }), async (req, res) => {
  const input = body.safeParse(req.body);
  if (!input.success) return void res.status(400).json({ error: 'Invalid request' });
  try {
    const [rates, zones] = await Promise.all([db.rate.findMany(), db.zone.findMany({ where: { active: true, region: { active: true } } })]);
    res.json(quote(input.data, rates, new Set(zones.map(z => z.id))));
  } catch { res.status(500).json({ error: 'Could not calculate price' }); }
});

// Delivery requests from the website
const text = z.string().trim().min(1).max(200);
const phone = z.string().trim().regex(/^\+?[0-9 ]{9,16}$/);
const requestBody = z.object({ 'Service': text, 'Sender': text, 'Sender phone': phone, 'Pickup': text, 'Pickup map': z.string().max(200).optional(),
  'Recipient': text, 'Recipient phone': phone, 'Destination': text, 'Destination map': z.string().max(200).optional(), 'Item': text });
app.post('/api/requests', rateLimit({ windowMs: 60000, limit: 5 }), async (req, res) => {
  const input = requestBody.safeParse(req.body);
  if (!input.success) return void res.status(400).json({ error: 'Check the form' });
  try {
    const reference = 'PB' + randomBytes(6).toString('hex').toUpperCase();
    await db.deliveryRequest.create({ data: { reference, details: input.data, history: [{ status: 'RECEIVED', createdAt: new Date().toISOString() }] } });
    res.status(201).json({ reference });
  } catch { res.sendStatus(500); }
});

// Private staff page. Sign in with any username and ADMIN_KEY as the password.
const statuses = ['RECEIVED', 'CONFIRMED', 'COLLECTED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'CANCELLED', 'RETURNED'];
const hash = (v: string) => createHash('sha256').update(v).digest();
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
app.use('/admin', rateLimit({ windowMs: 60000, limit: 30 }), (req, res, next) => {
  const key = process.env.ADMIN_KEY ?? '';
  if (key.length < 12) return void res.status(503).send('Set ADMIN_KEY (12 or more characters) in Render.');
  const given = Buffer.from((req.get('authorization') ?? '').replace('Basic ', ''), 'base64').toString();
  if (!timingSafeEqual(hash(given.slice(given.indexOf(':') + 1)), hash(key))) return void res.set('WWW-Authenticate', 'Basic realm="ParcelBridge"').sendStatus(401);
  res.set('Cache-Control', 'no-store');
  next();
});
app.get('/admin', async (_req, res) => {
  try {
    const rows = await db.deliveryRequest.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    res.send('<meta name="viewport" content="width=device-width"><h1>Delivery requests</h1>' + (rows.length ? rows.map(r =>
      `<hr><h3>${esc(r.reference)}: ${esc(r.status)}</h3><p>${esc(r.createdAt.toISOString())}</p>` +
      Object.entries(r.details as Record<string, unknown>).map(([k, v]) => `<div><b>${esc(k)}:</b> ${esc(v)}</div>`).join('') +
      `<form method="post" action="/admin/${esc(r.reference)}"><select name="status">${statuses.map(s => `<option${s === r.status ? ' selected' : ''}>${s}</option>`).join('')}</select> <button>Update</button></form>`
    ).join('') : '<p>No requests yet.</p>'));
  } catch { res.sendStatus(500); }
});
app.post('/admin/:reference', express.urlencoded({ extended: false }), async (req, res) => {
  if (req.get('sec-fetch-site') !== 'same-origin') return void res.sendStatus(403);
  const status = String(req.body.status);
  if (!statuses.includes(status)) return void res.sendStatus(400);
  try {
    const reference = String(req.params.reference);
    const r = await db.deliveryRequest.findUnique({ where: { reference } });
    if (!r) return void res.sendStatus(404);
    const history = r.history as unknown as { status: string; createdAt: string }[];
    if (r.status !== status) await db.deliveryRequest.update({ where: { reference }, data: { status, history: [...history, { status, createdAt: new Date().toISOString() }] } });
    res.redirect(303, '/admin');
  } catch { res.sendStatus(500); }
});

app.listen(Number(process.env.PORT ?? 4000));
