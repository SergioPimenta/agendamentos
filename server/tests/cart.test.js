import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startAsaasMock } from './helpers/asaasMock.js';

/* ---------- Asaas de mentira (Pix com QR code e fatura hospedada) ---------- */
const asaas = await startAsaasMock();
const WHK = 'whk_direct_token_1234567890_abcdefghij';
const { received } = asaas;
const payPix = (id) => asaas.pay(id, { billingType: 'PIX' });

process.env.SQLITE_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = 'senha-admin-123';
process.env.SEED_DEMO = 'false';
process.env.ASAAS_API_KEY = asaas.KEY;
process.env.ASAAS_API_URL = asaas.url;
process.env.ASAAS_WEBHOOK_TOKEN = WHK;
delete process.env.DB_HOST;

const { createApp } = await import('../index.js');
const { db } = await import('../db/index.js');
const { saveSettings } = await import('../services/settings.js');
const { addDays, nowLocal, weekdayOf } = await import('../utils/time.js');

let server;
let base;
let admin;
let client;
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
const CPF = '529.982.247-25';
const PHONE = '(41) 99999-0001';
const add = (over = {}, token = client) => call('POST', '/bookings', {
  token, body: { room_id: rooms[0].id, date: nextDay(), start_time: '10:00', end_time: '11:00', attendees: 1, cart: true, ...over },
});
const cart = async () => (await call('GET', '/cart', { token: client })).body;

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  client = (await call('POST', '/auth/register', { body: { name: 'Cliente Carrinho', email: 'carrinho@exemplo.com', password: 'senha-forte-1' } })).body.token;
  rooms = (await call('GET', '/rooms')).body.rooms;
  await db.run("UPDATE business_hours SET is_open = 1, open_time = '00:00', close_time = '23:59'");
  await saveSettings({ online_enabled: 'true', online_methods: 'pix,credit_card', pay_on_booking: 'false', cart_hold_minutes: '30' });
});

after(() => { server.close(); asaas.close(); });

describe('carrinho', () => {
  it('a configuração informa que o carrinho está disponível', async () => {
    assert.equal((await call('GET', '/payments/config', { token: client })).body.cart_enabled, true);
    const c = await cart();
    assert.equal(c.bookings.length, 0);
    assert.equal(c.total_cents, 0);
  });

  it('adiciona reservas ao carrinho: o horário fica guardado, mesmo com o pagamento na hora desligado', async () => {
    const a = await add({ start_time: '09:00', end_time: '10:00' });
    assert.equal(a.status, 201);
    assert.equal(a.body.in_cart, true);
    assert.equal(a.body.bookings[0].status, 'pending');
    assert.equal(a.body.bookings[0].awaiting_payment, true);
    const b = await add({ room_id: rooms[1].id, start_time: '14:00', end_time: '16:00' });
    assert.equal(b.status, 201);
    const c = await cart();
    assert.equal(c.bookings.length, 2);
    assert.equal(c.total_cents, a.body.bookings[0].price_cents + b.body.bookings[0].price_cents);
    assert.ok(c.expires_at);
  });

  it('o carrinho aceita repetição semanal: uma reserva por data', async () => {
    const before = (await cart()).bookings.length;
    const r = await add({ room_id: rooms[2].id, start_time: '08:00', end_time: '09:00', repeat_weeks: 2 });
    assert.equal(r.status, 201);
    assert.equal(r.body.bookings.length, 3);
    assert.equal((await cart()).bookings.length, before + 3);
  });

  it('remover um item libera o horário', async () => {
    const x = await add({ room_id: rooms[3].id, start_time: '11:00', end_time: '12:00' });
    const item = x.body.bookings[0];
    assert.equal((await call('POST', `/bookings/${item.id}/release-hold`, { token: client })).body.released, true);
    assert.equal((await cart()).bookings.some((b) => b.id === item.id), false);
    const free = await add({ room_id: rooms[3].id, date: item.date, start_time: '11:00', end_time: '12:00' });
    assert.equal(free.status, 201); // o mesmo horário voltou a ficar livre
    await call('POST', `/bookings/${free.body.bookings[0].id}/release-hold`, { token: client });
  });

  it('um Pix só paga o carrinho inteiro e confirma todas as reservas', async () => {
    const c = await cart();
    const ids = c.bookings.map((b) => b.id);
    assert.ok(ids.length >= 5);
    assert.equal((await call('POST', '/payments/cart', { token: client, body: { method: 'pix', document: '111.111.111-11', phone: PHONE } })).status, 422);

    const r = await call('POST', '/payments/cart', { token: client, body: { method: 'pix', document: CPF, phone: PHONE } });
    assert.equal(r.status, 200);
    assert.equal(r.body.payment.kind, 'cart');
    assert.equal(r.body.payment.amount_cents, c.total_cents);
    assert.ok(r.body.payment.pix_qr_code);
    assert.equal(received.length, 1); // uma cobrança só no Asaas
    assert.equal(received[0].body.value, c.total_cents / 100);

    // pedir de novo mostra o mesmo QR code
    const again = await call('POST', '/payments/cart', { token: client, body: { method: 'pix', document: CPF, phone: PHONE } });
    assert.equal(again.body.payment.id, r.body.payment.id);
    assert.equal(received.length, 1);

    payPix(received[0].id);
    const sync = await call('POST', `/payments/${r.body.payment.id}/sync`, { token: client });
    assert.equal(sync.body.payment.status, 'paid');
    assert.equal(sync.body.bookings.length, ids.length);
    assert.ok(sync.body.bookings.every((b) => b.status === 'confirmed' && b.payment_status === 'paid' && !b.awaiting_payment));
    assert.equal((await cart()).bookings.length, 0);
  });

  it('cartão: uma fatura do Asaas para todo o carrinho', async () => {
    await add({ room_id: rooms[0].id, start_time: '18:00', end_time: '19:00' });
    await add({ room_id: rooms[1].id, start_time: '18:00', end_time: '19:00' });
    const c = await cart();
    const r = await call('POST', '/payments', { token: client, body: { scope: 'cart', document: CPF } });
    assert.equal(r.status, 201);
    assert.equal(r.body.payment.kind, 'cart');
    assert.equal(r.body.payment.amount_cents, c.total_cents);
    assert.ok(r.body.payment.checkout_url);
    assert.match(r.body.payment.description, /2 reservas/);
  });

  it('esvaziar o carrinho libera todos os horários', async () => {
    const r = await call('POST', '/cart/clear', { token: client });
    assert.equal(r.body.released, 2);
    assert.equal((await cart()).bookings.length, 0);
  });

  it('a recepção não usa carrinho; sem pagamento online o carrinho é recusado', async () => {
    await saveSettings({ online_enabled: 'false' });
    const r = await add();
    assert.equal(r.status, 422);
    assert.match(r.body.message, /pagamento online/);
    assert.equal((await call('GET', '/payments/config', { token: client })).body.cart_enabled, false);
  });
});
