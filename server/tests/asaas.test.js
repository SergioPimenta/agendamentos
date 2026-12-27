import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startAsaasMock } from './helpers/asaasMock.js';

const asaas = await startAsaasMock();
const WHK = 'whk_test_token_1234567890_abcdefghijkl'; // o Asaas pede de 32 a 255 caracteres
const { received } = asaas;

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
const { nowLocal, nowStamp } = await import('../utils/time.js');
const { payInvoice } = await import('../services/finance.js');

let server;
let base;
let admin;
let client;
let other;
let me;
let rooms;
let codeN = 0;
const month = nowLocal().date.slice(0, 7);

const call = async (method, url, { token, body, raw } = {}) => {
  const res = await fetch(`${base}${raw ? '' : '/api'}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
};

const insertBooking = async ({ price = 10000, overtime = 0, day = '01', userId = me.id }) => {
  const date = `${month}-${day}`;
  const r = await db.run(
    `INSERT INTO bookings (code, room_id, user_id, date, start_time, end_time, start_at, end_at, status, title, notes, attendees,
       total_minutes, included_minutes, price_cents, payment_status, overtime_minutes, overtime_cents, overtime_payment_status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, '10:00', '11:00', ?, ?, 'confirmed', '', '', 1, 60, 0, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    [`P-${++codeN}-${Date.now() % 100000}`, rooms[0].id, userId, date, `${date} 10:00`, `${date} 11:00`, price, overtime ? 10 : 0, overtime, overtime ? 'pending' : 'none', userId, nowStamp(), nowStamp()],
  );
  return r.insertId;
};

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  admin = (await call('POST', '/auth/login', { body: { email: 'admin@harmonizeoser.com.br', password: 'senha-admin-123' } })).body.token;
  client = (await call('POST', '/auth/register', { body: { name: 'Cliente Teste', email: 'teste@exemplo.com', password: 'senha-forte-1', document: '529.982.247-25' } })).body.token;
  other = (await call('POST', '/auth/register', { body: { name: 'Outra Pessoa', email: 'outra@exemplo.com', password: 'senha-forte-2', document: '111.444.777-35' } })).body.token;
  me = (await call('GET', '/auth/me', { token: client })).body.user;
  rooms = (await call('GET', '/rooms')).body.rooms;
});

after(() => { server.close(); asaas.close(); });

describe('pagamento online (Asaas)', () => {
  const hook = (body, token = WHK) => fetch(`${base}/api/webhooks/asaas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'asaas-access-token': token } : {}) },
    body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
  const remoteId = async (paymentId) => (await db.get('SELECT provider_order_id FROM online_payments WHERE id = ?', [paymentId])).provider_order_id;

  it('fica desligado até a administração ativar', async () => {
    await insertBooking({ day: '01' });
    const r = await call('POST', '/payments', { token: client, body: { scope: 'month', month } });
    assert.equal(r.status, 422);
    assert.match(r.body.message, /não está ativado/);
    assert.equal((await call('GET', '/public')).body.settings.online_payments, false);
  });

  it('a tela de configuração vê o estado da integração sem receber a chave', async () => {
    const g = await call('GET', '/admin/finance/gateway', { token: admin });
    assert.equal(g.body.api_key_configured, true);
    assert.equal(g.body.mode, 'sandbox');
    assert.match(g.body.webhook_url, /\/api\/webhooks\/asaas$/);
    assert.ok(!JSON.stringify(g.body).includes(asaas.KEY));
    assert.equal((await call('GET', '/admin/finance/gateway', { token: client })).status, 403);
    const t = await call('POST', '/admin/finance/gateway/test', { token: admin });
    assert.equal(t.status, 200);
  });

  it('gera a cobrança com o valor em aberto, cadastra o cliente uma vez e reaproveita o mesmo link', async () => {
    await saveSettings({ online_enabled: 'true' });
    assert.equal((await call('GET', '/public')).body.settings.online_payments, true);
    await insertBooking({ price: 5000, overtime: 2000, day: '02' }); // 10000 + 5000 + 2000

    const a = await call('POST', '/payments', { token: client, body: { scope: 'month', month } });
    assert.equal(a.status, 201);
    assert.equal(a.body.payment.amount_cents, 17000);
    assert.equal(a.body.payment.status, 'pending');
    assert.match(a.body.payment.checkout_url, /^https:\/\/sandbox\.asaas\.test\/i\/pay_mock/);

    const sent = received.at(-1).body;
    assert.equal(sent.billingType, 'UNDEFINED'); // mais de uma forma: o cliente escolhe na fatura
    assert.equal(sent.value, 170); // reais, não centavos
    assert.match(sent.dueDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(sent.externalReference, `HZ-${a.body.payment.id}`);
    assert.match(sent.callback.successUrl, /\/app\/consumo\?pagamento=\d+$/);
    assert.equal(asaas.customersReceived.at(-1).name, 'Cliente Teste');
    assert.equal(asaas.customersReceived.at(-1).cpfCnpj, '52998224725');
    assert.equal((await db.get('SELECT asaas_customer_id FROM users WHERE id = ?', [me.id])).asaas_customer_id, sent.customer);
    assert.equal((await db.get('SELECT provider FROM online_payments WHERE id = ?', [a.body.payment.id])).provider, 'asaas');

    const before = received.length;
    const b = await call('POST', '/payments', { token: client, body: { scope: 'month', month } });
    assert.equal(b.body.payment.id, a.body.payment.id);
    assert.equal(received.length, before, 'não pode criar outra cobrança no Asaas');
  });

  it('só uma forma de pagamento ativa: a fatura já abre nela', async () => {
    await saveSettings({ online_methods: 'pix' });
    const bid = await insertBooking({ price: 1500, day: '08' });
    const r = await call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bid } });
    assert.equal(r.status, 201);
    assert.equal(received.at(-1).body.billingType, 'PIX');
    await saveSettings({ online_methods: 'pix,credit_card,boleto' });
    await db.run('DELETE FROM online_payments WHERE id = ?', [r.body.payment.id]);
    await db.run('DELETE FROM bookings WHERE id = ?', [bid]); // não pode entrar na fatura dos próximos testes
  });

  it('cliente sem CPF/CNPJ: a cobrança é recusada com aviso claro, e informar o CPF na hora resolve', async () => {
    const reg = await call('POST', '/auth/register', { body: { name: 'Sem Documento', email: 'semdoc@exemplo.com', password: 'senha-forte-3' } });
    const u = (await call('GET', '/auth/me', { token: reg.body.token })).body.user;
    const bid = await insertBooking({ price: 2200, day: '09', userId: u.id });
    const before = received.length;
    const r = await call('POST', '/payments', { token: reg.body.token, body: { scope: 'booking', booking_id: bid } });
    assert.equal(r.status, 422);
    assert.match(r.body.message, /CPF ou CNPJ/);
    assert.equal(received.length, before);

    const bad = await call('POST', '/payments', { token: reg.body.token, body: { scope: 'booking', booking_id: bid, document: '111.111.111-11' } });
    assert.equal(bad.status, 422);
    const ok = await call('POST', '/payments', { token: reg.body.token, body: { scope: 'booking', booking_id: bid, document: '390.533.447-05' } });
    assert.equal(ok.status, 201);
    assert.equal((await db.get('SELECT document FROM users WHERE id = ?', [u.id])).document, '39053344705');
  });

  it('cliente só enxerga e confirma as próprias cobranças', async () => {
    const id = (await call('POST', '/payments', { token: client, body: { scope: 'month', month } })).body.payment.id;
    assert.equal((await call('GET', `/payments/${id}`, { token: other })).status, 404);
    assert.equal((await call('POST', `/payments/${id}/sync`, { token: other })).status, 404);
    assert.equal((await call('GET', `/payments/${id}`, { token: client })).status, 200);
    assert.equal((await call('POST', '/payments', { token: other, body: { scope: 'month', month } })).status, 422); // nada em aberto para ele
  });

  it('webhook: sem o token certo é recusado e evento falso não dá baixa', async () => {
    assert.equal((await hook({ event: 'PAYMENT_RECEIVED', payment: { id: 'pay_x' } }, 'token-errado')).status, 401);
    assert.equal((await hook({ event: 'PAYMENT_RECEIVED', payment: { id: 'pay_x' } }, null)).status, 401);

    const open = (await db.get("SELECT id FROM online_payments WHERE status = 'pending' AND kind = 'invoice' ORDER BY id LIMIT 1"));
    const id = await remoteId(open.id);
    // Alguém forja um "PAYMENT_RECEIVED", mas a cobrança no Asaas continua pendente.
    const forged = await hook({ event: 'PAYMENT_RECEIVED', payment: { id, status: 'RECEIVED' } });
    assert.equal(forged.status, 200);
    assert.equal((await db.get('SELECT status FROM online_payments WHERE id = ?', [open.id])).status, 'pending');
    assert.equal((await db.get("SELECT COUNT(*) AS n FROM bookings WHERE user_id = ? AND payment_status = 'paid'", [me.id])).n, 0);

    assert.equal((await hook({ event: 'PAYMENT_RECEIVED', payment: { id: 'pay_desconhecido' } })).body.handled, false);
    assert.equal((await hook({ event: 'TRANSFER_DONE', transfer: {} })).body.reason, 'ignored_event');
  });

  it('pagamento confirmado no Asaas dá baixa nas reservas e entra no Financeiro', async () => {
    const pay = await db.get("SELECT id FROM online_payments WHERE status = 'pending' AND kind = 'invoice' ORDER BY id LIMIT 1");
    const id = await remoteId(pay.id);
    asaas.pay(id, { billingType: 'PIX', paymentDate: '2026-10-19' });

    const r = await hook({ event: 'PAYMENT_RECEIVED', payment: { id } });
    assert.equal(r.body.handled, true);

    const row = await db.get('SELECT * FROM online_payments WHERE id = ?', [pay.id]);
    assert.equal(row.status, 'paid');
    assert.equal(row.method, 'pix');
    assert.equal(row.paid_at, '2026-10-19 12:00:00');
    assert.equal(row.needs_review, 0);

    const bk = await db.query('SELECT payment_status, payment_method, paid_at, overtime_payment_status, overtime_payment_method FROM bookings WHERE user_id = ? AND price_cents IN (10000, 5000)', [me.id]);
    assert.ok(bk.every((b) => b.payment_status === 'paid' && b.payment_method === 'pix' && b.paid_at === '2026-10-19 12:00:00'));
    assert.ok(bk.some((b) => b.overtime_payment_status === 'paid' && b.overtime_payment_method === 'pix'));

    const inv = (await call('GET', '/admin/finance/receivables?status=paid', { token: admin })).body.rows.find((x) => x.month === month);
    assert.equal(inv.status, 'paid');
    const cash = (await call('GET', '/admin/finance/cashflow?from=2026-10-19&to=2026-10-19', { token: admin })).body;
    assert.ok(cash.movements.some((m) => m.type === 'in' && m.method === 'pix'));

    // Reenvio do mesmo evento não muda nada (idempotente).
    const again = await hook({ event: 'PAYMENT_CONFIRMED', payment: { id } });
    assert.equal(again.status, 200);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM online_payments WHERE status = ?', ['paid'])).n, 1);
  });

  it('valor pago menor que o cobrado não dá baixa e vai para revisão', async () => {
    const bid = await insertBooking({ price: 8000, day: '03' });
    const p = (await call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bid } })).body.payment;
    asaas.pay(await remoteId(p.id), { billingType: 'BOLETO', value: 50 });
    const r = await call('POST', `/payments/${p.id}/sync`, { token: client });
    assert.equal(r.body.payment.status, 'pending');
    assert.equal(r.body.payment.needs_review, true);
    assert.match(r.body.payment.note, /Pago a menos/);
    assert.equal((await db.get('SELECT payment_status FROM bookings WHERE id = ?', [bid])).payment_status, 'pending');
  });

  it('pago online o que já estava quitado manualmente é sinalizado para a administração', async () => {
    const bid = await insertBooking({ price: 3000, day: '04' });
    const p = (await call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bid } })).body.payment;
    await payInvoice({ userId: me.id, month, method: 'dinheiro' }); // a recepção recebeu em mãos antes
    asaas.pay(await remoteId(p.id), { billingType: 'CREDIT_CARD', status: 'CONFIRMED' });
    const r = await call('POST', `/payments/${p.id}/sync`, { token: client });
    assert.equal(r.body.payment.status, 'paid');
    assert.equal(r.body.payment.needs_review, true);
    assert.match(r.body.payment.note, /já estavam quitadas/);
    assert.equal((await db.get('SELECT payment_method FROM bookings WHERE id = ?', [bid])).payment_method, 'dinheiro'); // não sobrescreve
  });

  it('estorno depois de pago é sinalizado, sem desfazer a baixa sozinho', async () => {
    const paid = await db.get("SELECT id FROM online_payments WHERE status = 'paid' ORDER BY id LIMIT 1");
    asaas.payments.get(await remoteId(paid.id)).status = 'REFUNDED';
    const r = await call('POST', `/payments/${paid.id}/sync`, { token: client });
    assert.equal(r.body.payment.status, 'paid');
    assert.equal(r.body.payment.needs_review, true);
    assert.match((await db.get('SELECT note FROM online_payments WHERE id = ?', [paid.id])).note, /estornado/);
  });

  it('administração gera o link de cobrança e vê a lista com filtro de revisão', async () => {
    const bid = await insertBooking({ price: 4000, day: '05' });
    const r = await call('POST', '/admin/finance/payments', { token: admin, body: { user_id: me.id, scope: 'booking', booking_id: bid } });
    assert.equal(r.status, 201);
    assert.ok(r.body.payment.checkout_url);
    const review = (await call('GET', '/admin/finance/payments?status=review', { token: admin })).body.payments;
    assert.ok(review.length >= 2);
    assert.ok(review.every((p) => p.needs_review));
    assert.equal((await call('POST', '/admin/finance/payments', { token: client, body: { user_id: me.id, scope: 'booking', booking_id: bid } })).status, 403);
  });

  it('recusa do Asaas vira erro claro e não deixa cobrança fantasma', async () => {
    const bid = await insertBooking({ price: 2500, day: '06' });
    asaas.rejectNext('O vencimento informado é inválido.');
    const before = (await db.get('SELECT COUNT(*) AS n FROM online_payments')).n;
    const r = await call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bid } });
    assert.equal(r.status, 502);
    assert.match(r.body.message, /vencimento informado é inválido/);
    assert.equal((await db.get('SELECT COUNT(*) AS n FROM online_payments')).n, before);
  });

  it('cobrança abaixo de R$ 1,00 é recusada antes de chamar o Asaas', async () => {
    const bid = await insertBooking({ price: 50, day: '07' });
    const before = received.length;
    const r = await call('POST', '/payments', { token: client, body: { scope: 'booking', booking_id: bid } });
    assert.equal(r.status, 422);
    assert.equal(received.length, before);
  });
});
