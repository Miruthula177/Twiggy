import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const API_URL = process.env.API_URL ?? 'http://localhost:4011';

async function main() {
  const tokRes = await fetch(`${API_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru' }),
  });
  const { token } = (await tokRes.json()) as { token?: string };
  if (!token) throw new Error('Failed to get eval token');

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const client = new Client({ name: 'mcp-verify', version: '1.0.0' });
    const transport = new StreamableHTTPClientTransport(new URL(`${API_URL}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    try {
      const res = await client.callTool({ name, arguments: args });
      const text = (res.content as Array<{ type: string; text?: string }>)?.find(
        (c) => c.type === 'text'
      )?.text;
      if (!text) throw new Error(`Empty response for ${name}`);
      return JSON.parse(text);
    } finally {
      await client.close();
    }
  };

  const r = await call('search_restaurants', { limit: 30 });
  const openRest = r.restaurants.find((x: { isOpen: boolean }) => x.isOpen);
  if (!openRest) {
    throw new Error('No open restaurant found across 30 results right now (Asia/Kolkata).');
  }
  console.log('1. search_restaurants OK:', {
    count: r.count,
    first: openRest.id,
    openHours: openRest.openHours,
    isOpen: openRest.isOpen,
    hasDescription: 'description' in openRest,
  });

  const m = await call('get_menu', { restaurantId: openRest.id, safeOnly: true });
  const chosen = m.dishes[0];
  console.log('2. get_menu OK:', {
    restaurant: m.restaurant.id,
    chosenId: chosen.id,
    chosenName: chosen.name,
    price: chosen.price,
  });

  const a = await call('add_to_cart', { dishId: chosen.id, quantity: 1 });
  if (a.error) throw new Error(`add_to_cart failed: ${a.error}`);
  console.log('3. add_to_cart OK:', {
    items: a.items.length,
    dishId: a.items[0].dishId,
    subtotal: a.subtotal,
  });

  const v = await call('view_cart');
  console.log('4. view_cart OK:', {
    items: v.items.length,
    dishId: v.items[0].dishId,
    subtotal: v.subtotal,
  });

  const p = await call('preview_order');
  console.log('5. preview_order OK:', {
    hasConfirmationId: Boolean(p.confirmationId),
    subtotal: p.subtotal,
    total: p.total,
    etaMinutes: p.etaMinutes,
  });

  const o = await call('place_order', { confirmationId: p.confirmationId });
  console.log('6. place_order OK:', {
    orderId: o.orderId,
    status: o.status,
    dishId: o.items[0].dishId,
    matchesChosen: o.items[0].dishId === chosen.id,
    total: o.total,
  });

  const tr = await call('track_order', { orderId: o.orderId });
  console.log('7. track_order OK:', {
    orderId: tr.orderId,
    status: tr.status,
    canCancel: tr.canCancel,
  });

  const c = await call('cancel_order', { orderId: o.orderId });
  console.log('8. cancel_order OK:', {
    orderId: c.orderId,
    status: c.status,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
