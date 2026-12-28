import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.SQLITE_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = 'senha-admin-123';
process.env.SEED_DEMO = 'false';
delete process.env.DB_HOST;

const { createApp } = await import('../index.js');
const { db } = await import('../db/index.js');
const { addDays, nowLocal, weekdayOf } = await import('../utils/time.js');

let server;
let base;
let admin;
let client;
let clientId;
let rooms;
let dayOffset = 3;

const call = async (method, url, { token, body } = {}) => {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
};

const nextDay = () => {
  let d = addDays(nowLocal().date, dayOffset++);
  while ([0, 6].includes(weekdayOf(d))) d = addDays(d, 1);
  return d;
};
const book = (over = {}) => call('POST', '/bookings', {
  token: client, body: { room_id: rooms[0].id, date: nextDay(), start_time: '10:00', end_time: '11:00', attendees: 1, ...over },
});
const grant = (body) => call('POST', `/admin/users/${clientId}/discounts`, {
  token: admin, body: { kind: 'percent', percent: 20, max_uses: 2, expires_on: addDays(nowLocal().date, 30), room_ids: [], ...body },
});

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  admin = (await call('POST', '/auth/login', { body: { email: 'admin@harmonizeoser.com.br', password: 'senha-admin-123' } })).body.token;
  const reg = await call('POST', '/auth/register', { body: { name: 'Cliente Desconto', email: 'desconto@exemplo.com', password: 'senha-forte-1' } });
  client = reg.body.token;
  clientId = reg.body.user.id;
  rooms = (await call('GET', '/rooms')).body.rooms;
  await db.run("UPDATE business_hours SET is_open = 1, open_time = '00:00', close_time = '23:59'");
});

after(() => { server.close(); });

describe('desconto manual do cliente', () => {
  it('sem desconto cadastrado, a reserva custa o preço da sala', async () => {
    const r = await book();
    assert.equal(r.status, 201);
    assert.equal(r.body.bookings[0].price_cents, rooms[0].price_cents);
    assert.equal(r.body.bookings[0].discount_cents, 0);
  });

  it('valida o cadastro: valor, prazo no passado e sala inexistente', async () => {
    assert.equal((await grant({ percent: 0 })).status, 400);
    assert.equal((await grant({ kind: 'fixed', amount_cents: 50 })).status, 400);
    assert.equal((await grant({ expires_on: addDays(nowLocal().date, -1) })).status, 422);
    assert.equal((await grant({ room_ids: [99999] })).status, 422);
    assert.equal((await call('POST', `/admin/users/${clientId}/discounts`, { token: client, body: {} })).status, 403);
  });

  it('percentual: abate da reserva e respeita o limite de usos', async () => {
    const g = await grant({ percent: 20, max_uses: 2 });
    assert.equal(g.status, 201);
    assert.equal(g.body.discount.status, 'active');
    const price = rooms[0].price_cents;
    const a = await book();
    assert.equal(a.body.bookings[0].price_cents, Math.round(price * 0.8));
    assert.equal(a.body.bookings[0].discount_cents, price - Math.round(price * 0.8));
    const b = await book({ start_time: '13:00', end_time: '14:00' });
    assert.equal(b.body.bookings[0].price_cents, Math.round(price * 0.8));
    const c = await book({ start_time: '16:00', end_time: '17:00' }); // 3ª reserva: usos esgotados
    assert.equal(c.body.bookings[0].price_cents, price);
    const list = (await call('GET', `/admin/users/${clientId}`, { token: admin })).body.discounts;
    assert.equal(list[0].used, 2);
    assert.equal(list[0].status, 'exhausted');
  });

  it('cancelar a reserva devolve o uso do desconto', async () => {
    const list = (await call('GET', `/admin/users/${clientId}`, { token: admin })).body.discounts;
    const rows = await db.query('SELECT id FROM bookings WHERE discount_id = ? AND status = ?', [list[0].id, 'confirmed']);
    await call('POST', `/bookings/${rows[0].id}/cancel`, { token: admin, body: {} });
    const after = (await call('GET', `/admin/users/${clientId}`, { token: admin })).body.discounts;
    assert.equal(after[0].used, 1);
    assert.equal(after[0].status, 'active');
    const d = await book({ start_time: '18:00', end_time: '19:00' });
    assert.equal(d.body.bookings[0].price_cents, Math.round(rooms[0].price_cents * 0.8));
  });

  it('valor fixo vale só nas salas escolhidas e nunca passa do valor da reserva', async () => {
    await db.run('UPDATE client_discounts SET active = 0');
    const g = await grant({ kind: 'fixed', amount_cents: 1000, max_uses: 5, room_ids: [rooms[1].id] });
    assert.equal(g.status, 201);
    const other = await book({ room_id: rooms[0].id });
    assert.equal(other.body.bookings[0].discount_cents, 0); // sala fora da lista
    const inList = await book({ room_id: rooms[1].id });
    assert.equal(inList.body.bookings[0].discount_cents, 1000);
    assert.equal(inList.body.bookings[0].price_cents, rooms[1].price_cents - 1000);
    await db.run('UPDATE client_discounts SET amount_cents = 99999999 WHERE active = 1');
    const capped = await book({ room_id: rooms[1].id, start_time: '13:00', end_time: '14:00' });
    assert.equal(capped.body.bookings[0].price_cents, 0); // o desconto não vira crédito
  });

  it('desconto expirado ou cancelado não vale', async () => {
    await db.run('UPDATE client_discounts SET active = 0');
    const g = (await grant({ percent: 50, max_uses: 9 })).body.discount;
    await db.run('UPDATE client_discounts SET expires_on = ? WHERE id = ?', [addDays(nowLocal().date, -1), g.id]);
    const expired = await book({ start_time: '08:00', end_time: '09:00' });
    assert.equal(expired.body.bookings[0].discount_cents, 0);
    const g2 = (await grant({ percent: 50, max_uses: 9 })).body.discount;
    assert.equal((await call('DELETE', `/admin/discounts/${g2.id}`, { token: admin })).status, 200);
    const cancelled = await book({ start_time: '20:00', end_time: '21:00' });
    assert.equal(cancelled.body.bookings[0].discount_cents, 0);
  });

  it('com mais de um desconto, vale o que mais abate', async () => {
    await db.run('UPDATE client_discounts SET active = 0');
    await grant({ percent: 10, max_uses: 9 });
    await grant({ percent: 30, max_uses: 9 });
    const r = await book({ start_time: '07:00', end_time: '08:00' });
    assert.equal(r.body.bookings[0].price_cents, Math.round(rooms[0].price_cents * 0.7));
  });
});
