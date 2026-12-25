import express from 'express';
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
app.use(['/api/zones', '/api/quote', '/api/track'], (req, res, next) => {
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

app.listen(Number(process.env.PORT ?? 4000));
