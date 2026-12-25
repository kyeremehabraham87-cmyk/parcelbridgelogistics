export type Rate = { type: 'PICKUP'|'DELIVERY'|'DROPOFF'|'ROUTE'|'SURCHARGE'; originZoneId?: string|null; destZoneId?: string|null; code?: string|null; amountPesewas: number; effectiveFrom: Date; effectiveTo?: Date|null };
export type QuoteInput = { service: 'COLLECT'|'DROPOFF'; originZoneId: string; destZoneId: string; surcharges?: string[] };

/** originZoneId is the pickup zone, or the zone of the chosen office. */
export function quote(input: QuoteInput, rates: Rate[], activeZones: Set<string>, now = new Date()) {
  const { service, originZoneId: o, destZoneId: d } = input;
  if (!activeZones.has(o) || !activeZones.has(d)) return { available: false as const, reason: 'Outside active service areas' };
  const live = rates.filter(r => r.effectiveFrom <= now && (!r.effectiveTo || r.effectiveTo > now))
    .sort((a, b) => +b.effectiveFrom - +a.effectiveFrom);
  const find = (f: (r: Rate) => boolean) => live.find(f);
  const delivery = find(r => r.type === 'ROUTE' && r.originZoneId === o && r.destZoneId === d)
    ?? (service === 'DROPOFF' ? find(r => r.type === 'DROPOFF' && r.destZoneId === d) : undefined)
    ?? find(r => r.type === 'DELIVERY' && r.destZoneId === d);
  const pickup = service === 'COLLECT' ? find(r => r.type === 'PICKUP' && r.originZoneId === o) : undefined;
  const unavailable = { available: false as const, reason: 'Route unavailable: please request a quote' };
  if (!delivery || (service === 'COLLECT' && !pickup)) return unavailable;
  const items = [
    { label: 'Pickup fee', pesewas: pickup?.amountPesewas ?? 0 },
    { label: 'Delivery fee', pesewas: delivery.amountPesewas },
  ];
  for (const code of new Set(input.surcharges ?? [])) {
    const s = find(r => r.type === 'SURCHARGE' && r.code === code);
    if (!s) return unavailable;
    items.push({ label: code, pesewas: s.amountPesewas });
  }
  return { available: true as const, currency: 'GHS', items, totalPesewas: items.reduce((t, i) => t + i.pesewas, 0) };
}
