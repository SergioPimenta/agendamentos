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
let other;
let me;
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

/** Próximo dia útil, diferente a cada chamada, para os testes não colidirem. */
const nextDay = () => {
  let d = addDays(nowLocal().date, dayOffset++);
  while ([0, 6].includes(weekdayOf(d))) d = addDays(d, 1);
  return d;
};

const CPF = '529.982.247-25';
const PHONE = '(41) 99999-0001';

const book = async (over = {}, token = client) => {
  const body = { room_id: rooms[0].id, date: nextDay(), start_time: '10:00', end_time: '11:00', attendees: 1, ...over };
  const r = await call('POST', '/bookings', { token, body });
  return { ...r, booking: r.body.bookings?.[0], date: body.date };
};

const payWithPix = (bookingId, over = {}) => call('POST', '/payments/booking', { token: client, body: { booking_id: bookingId, method: 'pix', document: CPF, phone: PHONE, ...over } });
/** Cartão: o cliente segue para a fatura do Asaas (a cobrança nasce aqui; o pagamento acontece lá). */
const startCardLink = (bookingId, over = {}) => call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bookingId, document: CPF, ...over } });
const orderOf = async (paymentId) => (await db.get('SELECT provider_order_id FROM online_payments WHERE id = ?', [paymentId])).provider_order_id;

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  admin = (await call('POST', '/auth/login', { body: { email: 'admin@harmonizeoser.com.br', password: 'senha-admin-123' } })).body.token;
  client = (await call('POST', '/auth/register', { body: { name: 'Cliente Teste', email: 'teste@exemplo.com', password: 'senha-forte-1' } })).body.token;
  other = (await call('POST', '/auth/register', { body: { name: 'Outra Pessoa', email: 'outra@exemplo.com', password: 'senha-forte-2' } })).body.token;
  me = (await call('GET', '/auth/me', { token: client })).body.user;
  rooms = (await call('GET', '/rooms')).body.rooms;
});

after(() => { server.close(); asaas.close(); });

describe('pagamento no ato da reserva', () => {
  it('desligado: a reserva confirma na hora, como sempre', async () => {
    await saveSettings({ online_enabled: 'true', online_methods: 'pix,credit_card', pay_on_booking: 'false' });
    const r = await book({ start_time: '08:00', end_time: '09:00' });
    assert.equal(r.status, 201);
    assert.equal(r.body.payment_required, false);
    assert.equal(r.booking.status, 'confirmed');
    assert.equal(r.booking.awaiting_payment, false);
    assert.equal((await call('GET', '/payments/config', { token: client })).body.pay_on_booking, false);
  });

  it('ligado: a configuração mostra as formas para o popup', async () => {
    await saveSettings({ pay_on_booking: 'true', booking_hold_minutes: '15' });
    const c = (await call('GET', '/payments/config', { token: client })).body;
    assert.equal(c.pay_on_booking, true);
    assert.deepEqual(c.methods, ['pix', 'credit_card']);
    assert.equal(c.public_key, undefined);
    assert.equal(c.hold_minutes, 15);
    assert.equal((await call('GET', '/public')).body.settings.pay_on_booking, true);
  });

  it('o cliente reserva e o horário fica segurado, aguardando pagamento', async () => {
    const r = await book({ start_time: '10:00', end_time: '11:00' });
    assert.equal(r.status, 201);
    assert.equal(r.body.payment_required, true);
    assert.equal(r.booking.status, 'pending');
    assert.equal(r.booking.awaiting_payment, true);
    assert.ok(r.booking.hold_until);

    // ninguém mais consegue o mesmo horário, e ele aparece como ocupado para visitantes
    const day = (await call('GET', `/availability/day?date=${r.date}&room_id=${rooms[0].id}`)).body.rooms[0].slots.find((s) => s.time === '10:00');
    assert.equal(day.state, 'booked');
    assert.equal((await book({ start_time: '10:00', end_time: '11:00', date: r.date }, other)).status, 409);

    // não é "aprovação": o painel não conta e a recepção não pode aprovar
    assert.equal((await call('GET', '/admin/dashboard', { token: admin })).body.kpis.pending_approvals, 0);
    const approve = await call('POST', `/admin/bookings/${r.booking.id}/status`, { token: admin, body: { status: 'confirmed' } });
    assert.equal(approve.status, 422);
    assert.match(approve.body.message, /aguarda o pagamento/);
  });

  it('reserva da recepção e reserva recorrente não passam pelo pagamento na hora', async () => {
    const date = nextDay();
    const viaAdmin = await call('POST', '/bookings', { token: admin, body: { room_id: rooms[1].id, user_id: me.id, date, start_time: '14:00', end_time: '15:00', attendees: 1 } });
    assert.equal(viaAdmin.body.payment_required, false);
    assert.equal(viaAdmin.body.bookings[0].status, 'confirmed');

    const weekly = await book({ room_id: rooms[2].id, start_time: '16:00', end_time: '17:00', repeat_weeks: 2 });
    assert.equal(weekly.body.payment_required, false);
    assert.equal(weekly.body.bookings.length, 3);
    assert.ok(weekly.body.bookings.every((b) => b.status === 'confirmed'));
  });

  it('Pix: valida CPF e celular, devolve o QR code e reaproveita a mesma cobrança', async () => {
    const { booking } = await book({ room_id: rooms[3].id, start_time: '09:00', end_time: '10:00' });
    assert.equal((await payWithPix(booking.id, { document: '111.111.111-11' })).status, 422);
    assert.equal((await payWithPix(booking.id, { phone: '123' })).status, 422);

    const r = await payWithPix(booking.id);
    assert.equal(r.status, 200);
    assert.equal(r.body.payment.status, 'pending');
    assert.match(r.body.payment.pix_qr_code, /^00020101/);
    assert.equal(r.body.booking.status, 'pending');

    const sent = received.at(-1).body;
    assert.equal(sent.billingType, 'PIX');
    assert.equal(sent.value, Number(rooms[3].price_cents) / 100);
    assert.equal(sent.dueDate, nowLocal().date);
    assert.equal(asaas.customersReceived.at(-1).cpfCnpj, '52998224725');
    assert.equal(asaas.customersReceived.at(-1).mobilePhone, '41999990001');

    const before = received.length;
    const again = await payWithPix(booking.id);
    assert.equal(again.body.payment.id, r.body.payment.id);
    assert.equal(received.length, before, 'não pode gerar outro Pix');

    // CPF e telefone ficam no cadastro para a próxima vez
    const u = (await call('GET', '/auth/me', { token: client })).body.user;
    assert.equal(u.document, '52998224725');
  });

  it('Pix pago: a confirmação do Asaas confirma a reserva', async () => {
    const { booking } = await book({ room_id: rooms[4].id, start_time: '09:00', end_time: '10:00' });
    const p = (await payWithPix(booking.id)).body.payment;
    const orderId = await orderOf(p.id);

    const waiting = await call('POST', `/payments/${p.id}/sync`, { token: client });
    assert.equal(waiting.body.payment.status, 'pending');
    assert.equal(waiting.body.booking.status, 'pending');

    payPix(orderId);
    const done = await call('POST', `/payments/${p.id}/sync`, { token: client });
    assert.equal(done.body.payment.status, 'paid');
    assert.equal(done.body.booking.status, 'confirmed');
    assert.equal(done.body.booking.awaiting_payment, false);
    assert.equal(done.body.booking.payment_status, 'paid');
    const row = await db.get('SELECT payment_method, paid_at, hold_until FROM bookings WHERE id = ?', [booking.id]);
    assert.equal(row.payment_method, 'pix');
    assert.ok(row.paid_at);
    assert.equal(row.hold_until, null);

    // entra no fluxo de caixa
    const cash = (await call('GET', `/admin/finance/cashflow?from=${nowLocal().date}&to=${nowLocal().date}`, { token: admin })).body;
    assert.ok(cash.movements.some((m) => m.type === 'in' && m.method === 'pix'));
  });

  it('cartão: abre a fatura do Asaas; pago lá, a reserva confirma ao voltar', async () => {
    const { booking } = await book({ room_id: rooms[5].id, start_time: '09:00', end_time: '10:00' });
    assert.equal((await startCardLink(booking.id, { document: '111.111.111-11' })).status, 422);

    const link = await startCardLink(booking.id);
    assert.equal(link.status, 201);
    assert.match(link.body.payment.checkout_url, /^https:\/\/sandbox\.asaas\.test\/i\/pay_mock/);
    assert.equal(received.at(-1).body.billingType, 'UNDEFINED');
    assert.equal((await call('GET', `/bookings/${booking.id}`, { token: client })).body.booking.status, 'pending'); // horário segurado

    asaas.pay(await orderOf(link.body.payment.id), { billingType: 'CREDIT_CARD', status: 'CONFIRMED' });
    const done = await call('POST', `/payments/${link.body.payment.id}/sync`, { token: client });
    assert.equal(done.body.payment.status, 'paid');
    assert.equal(done.body.booking.status, 'confirmed');
    assert.equal((await db.get('SELECT payment_method FROM bookings WHERE id = ?', [booking.id])).payment_method, 'cartao');

    // Pix no popup só aceita o Pix; cartão por esse caminho não existe mais.
    assert.equal((await call('POST', '/payments/booking', { token: client, body: { booking_id: booking.id, method: 'credit_card', document: CPF, phone: PHONE } })).status, 400);
    assert.equal((await payWithPix(booking.id)).status, 409); // já pago
  });

  it('desistir libera o horário na hora, só para o dono e só enquanto não pago', async () => {
    const r = await book({ room_id: rooms[0].id, start_time: '12:00', end_time: '13:00' });
    assert.equal((await call('POST', `/bookings/${r.booking.id}/release-hold`, { token: other })).status, 404);
    const released = await call('POST', `/bookings/${r.booking.id}/release-hold`, { token: client });
    assert.equal(released.body.released, true);
    assert.equal((await call('GET', `/bookings/${r.booking.id}`, { token: client })).body.booking.status, 'cancelled');
    const slot = (await call('GET', `/availability/day?date=${r.date}&room_id=${rooms[0].id}`)).body.rooms[0].slots.find((s) => s.time === '12:00');
    assert.equal(slot.state, 'free');

    const paid = await book({ room_id: rooms[1].id, start_time: '12:00', end_time: '13:00' });
    const paidLink = (await startCardLink(paid.booking.id)).body.payment;
    asaas.pay(await orderOf(paidLink.id), { billingType: 'CREDIT_CARD', status: 'CONFIRMED' });
    await call('POST', `/payments/${paidLink.id}/sync`, { token: client });
    assert.equal((await call('POST', `/bookings/${paid.booking.id}/release-hold`, { token: client })).body.released, false);
    assert.equal((await call('GET', `/bookings/${paid.booking.id}`, { token: client })).body.booking.status, 'confirmed');
  });

  it('prazo vencido: o horário volta a ficar livre e não dá mais para pagar', async () => {
    const r = await book({ room_id: rooms[2].id, start_time: '12:00', end_time: '13:00' });
    await db.run("UPDATE bookings SET hold_until = '2020-01-01 00:00:00' WHERE id = ?", [r.booking.id]);

    const slot = (await call('GET', `/availability/day?date=${r.date}&room_id=${rooms[2].id}`)).body.rooms[0].slots.find((s) => s.time === '12:00');
    assert.equal(slot.state, 'free');
    const row = await db.get('SELECT status, cancel_reason FROM bookings WHERE id = ?', [r.booking.id]);
    assert.equal(row.status, 'cancelled');
    assert.equal(row.cancel_reason, 'Pagamento não concluído');

    const late = await payWithPix(r.booking.id);
    assert.equal(late.status, 422);
    assert.match(late.body.message, /O tempo para pagar/);
  });

  it('Pix pago depois que o horário foi liberado: não reativa a reserva e vai para revisão', async () => {
    const r = await book({ room_id: rooms[3].id, start_time: '12:00', end_time: '13:00' });
    const p = (await payWithPix(r.booking.id)).body.payment;
    const orderId = await orderOf(p.id);
    await call('POST', `/bookings/${r.booking.id}/release-hold`, { token: client });

    payPix(orderId);
    const hook = await fetch(`${base}/api/webhooks/asaas`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'asaas-access-token': WHK },
      body: JSON.stringify({ event: 'PAYMENT_RECEIVED', payment: { id: orderId } }),
    }).catch(() => null);
    const sync = await call('POST', `/payments/${p.id}/sync`, { token: client });
    assert.equal(sync.body.payment.status, 'paid');
    assert.equal(sync.body.payment.needs_review, true);
    assert.match(sync.body.payment.note, /já tinha sido liberada/);
    assert.equal((await call('GET', `/bookings/${r.booking.id}`, { token: client })).body.booking.status, 'cancelled');
    assert.equal(hook.status, 200);
  });
});
