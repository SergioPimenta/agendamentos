import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

process.env.SQLITE_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = 'senha-admin-123';
process.env.SEED_DEMO = 'false';
delete process.env.DB_HOST;

const { createApp } = await import('../index.js');
const { db } = await import('../db/index.js');
const { retentionPct } = await import('../services/cancellationPolicy.js');
const { addDays, addMinutesAt, nowLocal, nowStamp, weekdayOf } = await import('../utils/time.js');

let server;
let base;
let admin;
let client;
let clientId;
let room;
let rooms;
let seq = 0;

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

const weekday = (n = 3) => {
  let d = addDays(nowLocal().date, n);
  while ([0, 6].includes(weekdayOf(d))) d = addDays(d, 1);
  return d;
};

/** Reserva que começa daqui a `hours` horas (inserida direto, para testar qualquer antecedência). */
const insertBooking = async ({ hours, price = 6000, paid = false, minutes = 60 }) => {
  const raw = addMinutesAt(nowLocal().at, Math.round(hours * 60));
  const start = `${raw.slice(0, 14)}${raw.slice(14, 16) < '30' ? '00' : '30'}`; // alinhado ao passo de 30 min
  const end = addMinutesAt(start, minutes);
  const [date, startTime] = start.split(' ');
  const r = await db.run(
    `INSERT INTO bookings (code, room_id, user_id, date, start_time, end_time, start_at, end_at, status, title, notes, attendees,
       total_minutes, included_minutes, price_cents, payment_status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', '', '', 1, ?, 0, ?, ?, ?, ?, ?)`,
    [`CP-${++seq}`, rooms[seq % rooms.length].id, clientId, date, startTime, end.split(' ')[1], start, end, minutes, price, paid ? 'paid' : 'pending', clientId, nowStamp(), nowStamp()],
  );
  return { id: r.insertId, date, code: `CP-${seq}` };
};
const feeRows = () => db.query("SELECT * FROM receivables WHERE category = 'Taxas de cancelamento' ORDER BY id");

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  admin = (await call('POST', '/auth/login', { body: { email: 'admin@harmonizeoser.com.br', password: 'senha-admin-123' } })).body.token;
  const reg = await call('POST', '/auth/register', { body: { name: 'Cliente Política', email: 'politica@exemplo.com', password: 'senha-forte-1' } });
  client = reg.body.token;
  clientId = reg.body.user.id;
  rooms = (await call('GET', '/rooms')).body.rooms;
  room = rooms[0];
  // Espaço aberto o dia todo, para os testes não dependerem do horário em que rodam.
  await db.run("UPDATE business_hours SET is_open = 1, open_time = '00:00', close_time = '23:59'");
});

after(() => server.close());

describe('política de cancelamento', () => {
  it('faixas: sem custo a partir de 24h, 30% entre 12h e 24h, 60% abaixo de 12h', () => {
    const rules = { cancel_min_hours: 24, cancel_mid_hours: 12, cancel_mid_fee_pct: 30, cancel_low_fee_pct: 60 };
    assert.equal(retentionPct(24 * 60, rules), 0);
    assert.equal(retentionPct(48 * 60, rules), 0);
    assert.equal(retentionPct(24 * 60 - 1, rules), 30);
    assert.equal(retentionPct(12 * 60, rules), 30);
    assert.equal(retentionPct(12 * 60 - 1, rules), 60);
    assert.equal(retentionPct(1, rules), 60);
  });

  it('a configuração padrão traz as regras combinadas', async () => {
    const s = (await call('GET', '/admin/settings', { token: admin })).body.settings;
    assert.equal(s.cancel_min_hours, 24);
    assert.equal(s.cancel_mid_hours, 12);
    assert.equal(s.cancel_mid_fee_pct, 30);
    assert.equal(s.cancel_low_fee_pct, 60);
    assert.equal(s.credit_max_reschedules, 2);
    assert.equal(s.bank_credit_days, 30);
    const pub = (await call('GET', '/public')).body.settings;
    assert.equal(pub.cancel_mid_fee_pct, 30);
  });

  it('reserva não paga: sem custo com 24h+, taxa lançada a receber abaixo disso', async () => {
    const free = await insertBooking({ hours: 30 });
    const ok = await call('POST', `/bookings/${free.id}/cancel`, { token: client, body: {} });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.retention_pct, 0);
    assert.equal((await feeRows()).length, 0);

    const mid = await insertBooking({ hours: 20, price: 6000 });
    const m = await call('POST', `/bookings/${mid.id}/cancel`, { token: client, body: {} });
    assert.equal(m.status, 200);
    assert.equal(m.body.retention_pct, 30);
    assert.equal(m.body.fee_cents, 1800);

    const low = await insertBooking({ hours: 5, price: 6000 });
    const l = await call('POST', `/bookings/${low.id}/cancel`, { token: client, body: {} });
    assert.equal(l.body.retention_pct, 60);
    assert.equal(l.body.fee_cents, 3600);

    const fees = await feeRows();
    assert.deepEqual(fees.map((f) => Number(f.amount_cents)), [1800, 3600]);
    assert.ok(fees.every((f) => f.status === 'pending' && Number(f.user_id) === clientId));
    assert.match(fees[0].description, /Taxa de cancelamento CP-/);
  });

  it('reserva paga: o crédito volta descontado da retenção e vale 30 dias a partir da data da reserva', async () => {
    const b = await insertBooking({ hours: 20, price: 6000, paid: true, minutes: 100 }); // 100 min pagos
    const c = await call('POST', `/bookings/${b.id}/cancel`, { token: client, body: {} });
    assert.equal(c.body.retention_pct, 30);
    assert.equal(c.body.credited_minutes, 70);
    assert.equal(c.body.fee_cents, 0); // já estava paga: a retenção é o que não volta
    const lot = (await call('GET', '/me/packages', { token: client })).body.balance.lots.find((l) => l.name === `Reserva cancelada ${b.code}`);
    assert.equal(lot.remaining, 70);
    assert.equal(lot.expires_at, addDays(b.date, 30));
    assert.match(lot.note, /retenção de 30%/);
  });

  it('com mais de 24h, o crédito volta inteiro', async () => {
    const b = await insertBooking({ hours: 50, price: 6000, paid: true, minutes: 60 });
    const c = await call('POST', `/bookings/${b.id}/cancel`, { token: client, body: {} });
    assert.equal(c.body.credited_minutes, 60);
  });

  it('alterar o horário em cima da hora gera a taxa; alterar com antecedência ou só o título, não', async () => {
    const before = (await feeRows()).length;
    const near = await insertBooking({ hours: 20, price: 5000 });
    const d = weekday(6);
    const moved = await call('PUT', `/bookings/${near.id}`, { token: client, body: { date: d, start_time: '10:00', end_time: '11:00' } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.booking.alteration_fee_pct, 30);
    assert.equal(moved.body.booking.alteration_fee_cents, 1500);
    const fees = await feeRows();
    assert.equal(fees.length, before + 1);
    assert.match(fees.at(-1).description, /Taxa de alteração/);

    const titleOnly = await insertBooking({ hours: 20, price: 5000 });
    const t = await call('PUT', `/bookings/${titleOnly.id}`, { token: client, body: { title: 'só o título' } });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.body.booking.alteration_fee_cents, 0);

    const far = await insertBooking({ hours: 40, price: 5000 });
    const f = await call('PUT', `/bookings/${far.id}`, { token: client, body: { date: weekday(7), start_time: '10:00', end_time: '11:00' } });
    assert.equal(f.body.booking.alteration_fee_cents, 0);

    const adminMove = await insertBooking({ hours: 3, price: 5000 });
    const a = await call('PUT', `/bookings/${adminMove.id}`, { token: admin, body: { date: weekday(8), start_time: '10:00', end_time: '11:00' } });
    assert.equal(a.status, 200);
    assert.equal(a.body.booking.alteration_fee_cents, 0);
    assert.equal((await feeRows()).length, before + 1);
  });

  it('a reserva mostra quanto custaria cancelar agora', async () => {
    const b = await insertBooking({ hours: 8, price: 4000 });
    const r = await call('GET', `/bookings/${b.id}`, { token: client });
    assert.equal(r.body.booking.fee_pct, 60);
    assert.equal(r.body.booking.can_cancel, true);
  });

  it('depois do início o cliente não cancela nem altera; a administração cancela sem retenção', async () => {
    const started = await insertBooking({ hours: -0.5, price: 4000, paid: true });
    assert.equal((await call('POST', `/bookings/${started.id}/cancel`, { token: client, body: {} })).status, 403);
    assert.equal((await call('PUT', `/bookings/${started.id}`, { token: client, body: { title: 'x' } })).status, 403);
    const before = (await feeRows()).length;
    const a = await call('POST', `/bookings/${started.id}/cancel`, { token: admin, body: {} });
    assert.equal(a.status, 200);
    assert.equal(a.body.retention_pct, 0);
    assert.equal(a.body.credited_minutes, 60);
    assert.equal((await feeRows()).length, before);
  });

  it('o crédito de uma reserva cancelada só pode ser remanejado em até 2 reservas', async () => {
    await db.run("UPDATE package_purchases SET status = 'cancelled'"); // zera os créditos dos testes anteriores
    const big = await insertBooking({ hours: 100, price: 60000, paid: true, minutes: 600 });
    const c = await call('POST', `/bookings/${big.id}/cancel`, { token: client, body: {} });
    assert.equal(c.body.credited_minutes, 600);

    const days = [weekday(15)];
    for (let i = 0; i < 3; i++) { let n = addDays(days.at(-1), 1); while ([0, 6].includes(weekdayOf(n))) n = addDays(n, 1); days.push(n); }
    const book = async (i, start, end) => {
      const r = await call('POST', '/bookings', { token: client, body: { room_id: room.id, date: days[i], start_time: start, end_time: end, attendees: 1 } });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.bookings[0];
    };
    const first = await book(0, '09:00', '10:00');
    const second = await book(1, '09:00', '10:00');
    const third = await book(2, '09:00', '10:00');
    assert.equal(first.package_minutes, 60);
    assert.equal(second.package_minutes, 60);
    assert.equal(third.package_minutes, 0, 'a terceira reserva não pode usar o mesmo crédito');
    assert.ok(third.price_cents > 0);

    // Cancelar uma delas libera a vaga do limite.
    await call('POST', `/bookings/${first.id}/cancel`, { token: client, body: {} });
    const fourth = await book(3, '09:00', '10:00');
    assert.equal(fourth.package_minutes, 60);
  });
});

describe('intervalo entre reservas', () => {
  it('o cliente não reserva colado em outra reserva da sala; a recepção pode', async () => {
    const r = rooms[0];
    assert.equal(r.buffer_minutes, 60);
    let d = weekday(30);
    const mk = (token, start, end) => call('POST', '/bookings', { token, body: { room_id: r.id, date: d, start_time: start, end_time: end, attendees: 1 } });
    assert.equal((await mk(client, '10:00', '11:00')).status, 201);
    assert.equal((await mk(client, '11:00', '12:00')).status, 409); // colado depois
    assert.equal((await mk(client, '11:30', '12:30')).status, 409); // dentro do intervalo
    assert.equal((await mk(client, '08:30', '09:30')).status, 409); // colado antes
    assert.equal((await mk(client, '12:00', '13:00')).status, 201); // 1h de folga
    assert.equal((await mk(admin, '09:30', '10:30')).status, 409); // sobreposição real continua barrada
    assert.equal((await mk(admin, '11:00', '12:00')).status, 201); // recepção emenda
    const grid = (await call('GET', `/availability/day?date=${d}&room_id=${r.id}`, { token: client })).body.rooms[0].slots;
    assert.equal(grid.find((x) => x.time === '11:00').state, 'booked');
  });
});
