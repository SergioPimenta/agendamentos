import { config } from '../config.js';
import { db } from '../db/index.js';
import { digits, isValidCnpj, isValidCpf, parsePhone } from '../utils/documents.js';
import { isPlaceholderEmail, shownEmail } from '../utils/email.js';
import { HttpError } from '../utils/http.js';
import { addMinutesAt, nowLocal, nowStamp } from '../utils/time.js';
import { CONSUMING, inList } from './availability.js';
import { MIN_ONLINE_CENTS, formatBRL, getBookingRow, notifyBookingPaid, releaseExpiredHolds } from './bookings.js';
import { sendTemplated } from './emailTemplates.js';
import { METHOD_MAP, PAID_STATUSES, REVERSED_STATUSES, asaasBaseUrl, asaasConfigured, asaasMode, createCustomer, createPayment, getPayment, getPixQrCode, toCents } from './asaas.js';
import { processShiftPurchases } from './fixedShift.js';
import { activatePackageForReceivable } from './packages.js';
import { activatePlanForReceivable } from './plans.js';
import { getSettings, onlinePaymentsReady } from './settings.js';

/**
 * Cobrança online (Asaas) das faturas e reservas dos clientes.
 *
 *  1. Criamos a cobrança no Asaas para o valor em aberto (o cliente paga na fatura hospedada) e guardamos o que ela quita (`items`).
 *  2. O cliente paga no Asaas (Pix, cartão ou boleto).
 *  3. O webhook (ou o retorno do cliente) manda consultar a cobrança no Asaas. Só depois dessa consulta damos baixa.
 *  4. A baixa grava data e forma de pagamento, então entra sozinha no Financeiro (contas a receber e fluxo de caixa).
 */

const MIN_CENTS = MIN_ONLINE_CENTS; // cobranças online abaixo de R$ 1,00 não compensam (e o Pix/boleto podem recusar)

const parseItems = (row) => {
  try { return JSON.parse(row.items); } catch { return { bookings: [], receivables: [] }; }
};

/** Cobrança como a API devolve. `checkout_url` só aparece enquanto ainda dá para pagar. */
export function presentPayment(row) {
  const expired = row.status === 'pending' && row.expires_at && row.expires_at < nowLocal().stamp;
  const open = row.status === 'pending' && !expired;
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    user_name: row.user_name ?? undefined,
    user_email: row.user_email == null ? undefined : shownEmail(row.user_email),
    kind: row.kind,
    description: row.description,
    amount_cents: Number(row.amount_cents),
    status: row.status,
    display_status: expired ? 'expired' : row.status,
    method: row.method,
    paid_at: row.paid_at,
    expires_at: row.expires_at,
    checkout_url: open ? row.checkout_url : null,
    pix_qr_code: open ? row.pix_qr_code ?? null : null,
    needs_review: Boolean(Number(row.needs_review)),
    note: row.note,
    created_at: row.created_at,
  };
}

const paymentRow = (id) =>
  db.get(
    `SELECT p.*, u.name AS user_name, u.email AS user_email FROM online_payments p JOIN users u ON u.id = p.user_id WHERE p.id = ?`,
    [id],
  );

/* ---------------- criar cobrança ---------------- */

/** Reservas seguradas no carrinho do cliente (à espera do pagamento único). */
export async function cartRows(userId) {
  return db.query(
    `SELECT b.id, b.code, b.date, b.start_time, b.end_time, b.price_cents, b.hold_until, r.name AS room_name
       FROM bookings b JOIN rooms r ON r.id = b.room_id
      WHERE b.user_id = ? AND b.status = 'pending' AND b.hold_until IS NOT NULL AND b.hold_until >= ?
        AND b.payment_status = 'pending' AND b.price_cents > 0
      ORDER BY b.start_at`,
    [userId, nowStamp()],
  );
}

/** Ao ir pagar, garante pelo menos o tempo normal de pagamento para todas as reservas do carrinho. */
async function extendCartHolds(userId, rules) {
  const until = `${addMinutesAt(nowLocal().at, rules.booking_hold_minutes || 15)}:00`;
  await db.run(
    "UPDATE bookings SET hold_until = ?, updated_at = ? WHERE user_id = ? AND status = 'pending' AND hold_until IS NOT NULL AND hold_until >= ? AND hold_until < ?",
    [until, nowStamp(), userId, nowStamp(), until],
  );
}

/** Monta o que a cobrança vai quitar: partes em aberto de reservas (valor e excedente) e lançamentos avulsos. */
async function collectItems({ userId, scope, month, bookingId, receivableId }) {
  const items = { bookings: [], receivables: [] };
  let description = '';

  if (scope === 'cart') {
    const rows = await cartRows(userId);
    for (const b of rows) items.bookings.push({ id: Number(b.id), part: 'price', cents: Number(b.price_cents) });
    description = `Carrinho: ${rows.length} reserva${rows.length === 1 ? '' : 's'}`;
  } else if (scope === 'month' || scope === 'booking') {
    const where = scope === 'month' ? 'SUBSTR(b.date, 1, 7) = ?' : 'b.id = ?';
    const rows = await db.query(
      `SELECT b.id, b.code, b.date, b.price_cents, b.payment_status, b.overtime_cents, b.overtime_payment_status
         FROM bookings b
        WHERE b.user_id = ? AND ${where} AND b.status IN (${inList(CONSUMING)})
          AND ((b.price_cents > 0 AND b.payment_status = 'pending') OR (b.overtime_cents > 0 AND b.overtime_payment_status = 'pending'))
        ORDER BY b.start_at`,
      [userId, scope === 'month' ? month : bookingId],
    );
    for (const b of rows) {
      if (Number(b.price_cents) > 0 && b.payment_status === 'pending') items.bookings.push({ id: Number(b.id), part: 'price', cents: Number(b.price_cents) });
      if (Number(b.overtime_cents) > 0 && b.overtime_payment_status === 'pending') items.bookings.push({ id: Number(b.id), part: 'overtime', cents: Number(b.overtime_cents) });
    }
    description = scope === 'month' ? `Fatura de ${month.slice(5)}/${month.slice(0, 4)}` : rows[0] ? `Reserva ${rows[0].code} (${rows[0].date.split('-').reverse().join('/')})` : '';
  } else if (scope === 'receivable') {
    const r = await db.get("SELECT id, description, amount_cents FROM receivables WHERE id = ? AND status = 'pending' AND (user_id = ? OR user_id IS NULL)", [receivableId, userId]);
    if (r) {
      items.receivables.push({ id: Number(r.id), cents: Number(r.amount_cents) });
      description = r.description;
    }
  }

  const total = [...items.bookings, ...items.receivables].reduce((a, i) => a + i.cents, 0);
  return { items, total, description };
}

const BILLING = { pix: 'PIX', boleto: 'BOLETO', credit_card: 'CREDIT_CARD' };
const onlineMethods = (rules) => String(rules.online_methods || 'pix,credit_card,boleto').split(',').filter(Boolean);

/** Vencimento (AAAA-MM-DD) e momento em que o link deixa de valer, a partir da validade configurada. */
const dueIn = (minutes) => {
  const at = addMinutesAt(nowLocal().at, minutes); // "AAAA-MM-DD HH:MM"
  return { dueDate: at.slice(0, 10), expiresAt: `${at}:00` };
};

/** Garante o cadastro do cliente no Asaas (ele exige CPF/CNPJ) e guarda o id para as próximas cobranças. */
async function ensureCustomer(user) {
  if (user.asaas_customer_id) return user.asaas_customer_id;
  const doc = digits(user.document || '');
  if (!(isValidCpf(doc) || isValidCnpj(doc))) {
    throw new HttpError(422, 'O cadastro do cliente está sem um CPF ou CNPJ válido (o Asaas exige). Complete o cadastro e tente de novo.');
  }
  const ph = parsePhone(user.phone);
  const id = await createCustomer({
    name: user.name,
    email: isPlaceholderEmail(user.email) ? null : user.email,
    document: doc,
    phone: ph ? `${ph.area_code}${ph.number}` : null,
    externalReference: `user-${user.id}`,
  });
  await db.run('UPDATE users SET asaas_customer_id = ?, updated_at = ? WHERE id = ?', [id, nowStamp(), user.id]);
  return id;
}

/**
 * Gera (ou reaproveita) o link de pagamento. `actor` é quem pediu: o próprio cliente ou a administração.
 * Um cliente só cobra a si mesmo.
 */
export async function createCharge({ actor, userId, scope, month, bookingId, receivableId, document, trusted = false, successPath = '/app/consumo' }) {
  const rules = await getSettings();
  if (!onlinePaymentsReady(rules)) throw new HttpError(422, 'O pagamento online não está ativado.');
  if (actor.role !== 'admin' && Number(actor.id) !== Number(userId)) throw new HttpError(403, 'Você só pode pagar as suas próprias contas.');
  // `trusted`: o próprio servidor gerou o lançamento (ex.: mensalidade de troca de plano) para este cliente.
  if (scope === 'receivable' && actor.role !== 'admin' && !trusted) throw new HttpError(403, 'Apenas a administração gera cobrança de lançamentos avulsos.');

  const user = await db.get('SELECT id, name, email, document, phone, asaas_customer_id FROM users WHERE id = ? AND active = 1', [userId]);
  if (!user) throw new HttpError(404, 'Cliente não encontrado.');
  const given = digits(document || '');
  if (given && !(isValidCpf(given) || isValidCnpj(given))) throw new HttpError(422, 'Informe um CPF ou CNPJ válido.');
  if (given && given !== digits(user.document || '')) {
    await db.run('UPDATE users SET document = ?, updated_at = ? WHERE id = ?', [given, nowStamp(), userId]);
    user.document = given;
  }

  if (scope === 'cart') await extendCartHolds(userId, rules);
  const { items, total, description } = await collectItems({ userId, scope, month, bookingId, receivableId });
  if (total <= 0) throw new HttpError(422, 'Não há nada em aberto para pagar.');
  if (total < MIN_CENTS) throw new HttpError(422, 'O valor mínimo para pagamento online é R$ 1,00.');

  // Já existe um link válido para exatamente isto? Reaproveita, em vez de gerar outro.
  const key = JSON.stringify(items);
  const existing = await db.query(
    "SELECT id, items, expires_at FROM online_payments WHERE user_id = ? AND status = 'pending' AND provider_order_id IS NOT NULL AND expires_at > ?",
    [userId, nowLocal().stamp],
  );
  const same = existing.find((e) => JSON.stringify(parseItems(e)) === key);
  if (same) return presentPayment(await paymentRow(same.id));

  const customer = await ensureCustomer(user);
  const methods = onlineMethods(rules);
  const { dueDate, expiresAt } = dueIn(rules.online_expires_minutes);
  const now = nowStamp();
  const created = await db.run(
    `INSERT INTO online_payments (user_id, provider, kind, description, items, amount_cents, status, created_by, created_at, updated_at)
     VALUES (?, 'asaas', ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [userId, scope === 'month' ? 'invoice' : scope, description, key, total, actor.id, now, now],
  );
  const id = created.insertId;

  try {
    const payment = await createPayment({
      customer,
      // Uma forma só: a fatura já abre nela. Mais de uma: o cliente escolhe (vale o que estiver ativo na conta do Asaas).
      billingType: methods.length === 1 ? BILLING[methods[0]] ?? 'UNDEFINED' : 'UNDEFINED',
      amount_cents: total,
      dueDate,
      description: `${description} — ${rules.business_name}`,
      externalReference: `HZ-${id}`,
      successUrl: `${config.appUrl}${successPath}?pagamento=${id}`,
    });
    if (!payment.invoiceUrl) throw new HttpError(502, 'O Asaas não devolveu o link de pagamento.');
    await db.run(
      'UPDATE online_payments SET provider_order_id = ?, checkout_url = ?, expires_at = ?, updated_at = ? WHERE id = ?',
      [payment.id, payment.invoiceUrl, expiresAt, nowStamp(), id],
    );
  } catch (err) {
    await db.run('DELETE FROM online_payments WHERE id = ?', [id]); // não deixa cobrança "fantasma" sem link
    throw err;
  }
  return presentPayment(await paymentRow(id));
}

/* ---------------- confirmar pagamento ---------------- */

/** Quando o Asaas diz que o pagamento caiu (AAAA-MM-DD) → carimbo local. Hoje vira "agora"; dia anterior vira meio-dia. */
const paidStamp = (p) => {
  const day = String(p?.confirmedDate || p?.paymentDate || p?.clientPaymentDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day === nowLocal().date) return nowStamp();
  return `${day} 12:00:00`;
};

/** Dá baixa no que a cobrança quita. Tudo numa transação, e só uma vez (idempotente). */
async function settle(payment, asaasPayment) {
  const paidCents = toCents(asaasPayment?.value);
  if (paidCents < Number(payment.amount_cents)) {
    await db.run('UPDATE online_payments SET needs_review = 1, note = ?, last_event = ?, updated_at = ? WHERE id = ?', [
      `Pago a menos: ${formatBRL(paidCents)} de ${formatBRL(Number(payment.amount_cents))}. Confira no Asaas.`, 'underpaid', nowStamp(), payment.id,
    ]);
    return false;
  }

  const rules = await getSettings();
  const method = METHOD_MAP[String(asaasPayment?.billingType || '').toUpperCase()] ?? 'outro';
  const stamp = paidStamp(asaasPayment);
  const items = parseItems(payment);
  let settled = 0;
  let skipped = 0;
  let cancelledPaid = 0;
  const confirmed = [];

  const done = await db.transaction(async (tx) => {
    const current = await tx.get(tx.forUpdate('SELECT status FROM online_payments WHERE id = ?'), [payment.id]);
    if (current.status === 'paid') return false;

    for (const it of items.bookings) {
      const bk = await tx.get('SELECT status, hold_until FROM bookings WHERE id = ?', [it.id]);
      if (bk?.status === 'cancelled') { cancelledPaid++; continue; } // o prazo para pagar acabou e o horário foi liberado

      const r = it.part === 'overtime'
        ? await tx.run(
            "UPDATE bookings SET overtime_payment_status = 'paid', overtime_paid_at = ?, overtime_payment_method = ?, updated_at = ? WHERE id = ? AND overtime_payment_status = 'pending'",
            [stamp, method, nowStamp(), it.id],
          )
        : await tx.run(
            "UPDATE bookings SET payment_status = 'paid', paid_at = ?, payment_method = ?, updated_at = ? WHERE id = ? AND payment_status = 'pending'",
            [stamp, method, nowStamp(), it.id],
          );
      if (r.changes > 0) settled++; else skipped++;

      // Reserva que estava segurada à espera do pagamento: agora confirma (ou fica para aprovação, se for o caso).
      if (it.part === 'price' && bk?.hold_until) {
        await tx.run('UPDATE bookings SET status = ?, hold_until = NULL, updated_at = ? WHERE id = ?', [rules.require_approval ? 'pending' : 'confirmed', nowStamp(), it.id]);
        confirmed.push(it.id);
      }
    }
    for (const it of items.receivables) {
      const r = await tx.run("UPDATE receivables SET status = 'paid', paid_at = ?, payment_method = ?, updated_at = ? WHERE id = ? AND status = 'pending'", [stamp, method, nowStamp(), it.id]);
      if (r.changes > 0) {
        settled++;
        await activatePlanForReceivable(it.id, tx); // mensalidade de troca de plano: o novo plano passa a valer
        await activatePackageForReceivable(it.id, tx); // compra de pacote de horas: vira saldo
      } else skipped++;
    }

    const review = skipped > 0 || cancelledPaid > 0;
    const note = cancelledPaid > 0
      ? 'Pagamento recebido para uma reserva que já tinha sido liberada (o prazo para pagar acabou). Faça a reserva de novo para o cliente ou estorne no Asaas.'
      : settled === 0
        ? 'Pago online, mas as contas já estavam quitadas. Verifique se é preciso estornar no Asaas.'
        : skipped > 0 ? 'Parte das contas já estava quitada manualmente.' : null;
    await tx.run(
      `UPDATE online_payments SET status = 'paid', method = ?, paid_at = ?, provider_charge_id = ?, needs_review = ?, note = ?, last_event = 'paid', updated_at = ? WHERE id = ?`,
      [method, stamp, null, review ? 1 : 0, note, nowStamp(), payment.id],
    );
    return true;
  });

  if (done) {
    processShiftPurchases().catch((e) => console.error('[turno fixo] falha ao criar as reservas:', e.message));
    for (const id of confirmed) notifyBookingPaid(id).catch(() => {});
    const row = await paymentRow(payment.id);
    sendTemplated('payment_received', {
      to: row.user_email,
      vars: {
        nome: String(row.user_name).trim().split(' ')[0],
        nome_completo: row.user_name,
        email: row.user_email,
        descricao: row.description,
        valor_pago: formatBRL(Number(row.amount_cents)),
        forma: { pix: 'Pix', boleto: 'Boleto', cartao: 'Cartão', outro: 'Outro' }[method] ?? 'Outro',
      },
    }).catch(() => {});
  }
  return done;
}

/** Atualiza a cobrança com o que o Asaas diz agora (consulta o pagamento na API). */
export async function syncPayment(id) {
  const payment = await paymentRow(id);
  if (!payment) throw new HttpError(404, 'Pagamento não encontrado.');
  if (!payment.provider_order_id || payment.provider !== 'asaas') return presentPayment(payment); // cobranças antigas (Pagar.me) não são consultadas

  const remote = await getPayment(payment.provider_order_id);
  const status = String(remote?.status || '');

  if (PAID_STATUSES.includes(status) && payment.status !== 'paid') {
    await settle(payment, remote);
  } else if (payment.status === 'paid') {
    // Já quitado aqui; se o Asaas devolveu ou contestou depois, avisa a administração (não desfazemos a baixa sozinhos).
    if (REVERSED_STATUSES.includes(status)) {
      await db.run('UPDATE online_payments SET needs_review = 1, note = ?, last_event = ?, updated_at = ? WHERE id = ?', [
        'Este pagamento foi estornado ou contestado no Asaas. Reabra a cobrança no Financeiro, se for o caso.', 'refunded', nowStamp(), payment.id,
      ]);
    }
  } else if (remote?.deleted === true) {
    await db.run("UPDATE online_payments SET status = 'canceled', last_event = 'canceled', updated_at = ? WHERE id = ?", [nowStamp(), payment.id]);
  } else if (status === 'CREDIT_CARD_CAPTURE_REFUSED' || remote?.creditCardCaptureRefused) {
    // O cliente pode tentar de novo no mesmo link; só registramos a falha.
    await db.run("UPDATE online_payments SET last_event = 'failed', note = ?, updated_at = ? WHERE id = ?", ['Última tentativa de pagamento foi recusada.', nowStamp(), payment.id]);
  } else {
    await db.run('UPDATE online_payments SET last_event = ?, updated_at = ? WHERE id = ?', [status.toLowerCase().slice(0, 40) || 'pending', nowStamp(), payment.id]);
  }
  return presentPayment(await paymentRow(id));
}

/** Aviso do webhook → descobre a cobrança pelo pagamento do Asaas e sincroniza. Eventos de outros assuntos são ignorados. */
export async function handleWebhookEvent(event) {
  const type = String(event?.event || '');
  if (!type.startsWith('PAYMENT_')) return { handled: false, reason: 'ignored_event' };
  const remoteId = event?.payment?.id;
  if (!remoteId) return { handled: false, reason: 'no_payment' };
  let row = await db.get('SELECT id FROM online_payments WHERE provider_order_id = ?', [String(remoteId)]);
  if (!row) {
    const ref = /^HZ-(\d+)$/.exec(String(event?.payment?.externalReference || ''));
    if (ref) row = await db.get('SELECT id FROM online_payments WHERE id = ? AND provider_order_id IS NULL', [Number(ref[1])]);
  }
  if (!row) return { handled: false, reason: 'unknown_payment' };
  await syncPayment(row.id);
  return { handled: true };
}

/* ---------------- Pix da reserva dentro do popup ---------------- */

/**
 * Cobra a reserva que está "segurada" aguardando pagamento, por Pix (devolve o QR code). Cartão e boleto seguem
 * pela fatura do Asaas (createCharge). Quando o Pix cai, a reserva é confirmada.
 */
export async function payBookingDirect({ actor, bookingId, method, document, phone }) {
  await releaseExpiredHolds();
  const rules = await getSettings();
  const row = await getBookingRow(bookingId);
  if (actor.role !== 'admin' && Number(row.user_id) !== Number(actor.id)) throw new HttpError(404, 'Reserva não encontrada.');
  if (row.payment_status === 'paid') throw new HttpError(409, 'Esta reserva já foi paga.');
  if (row.status !== 'pending' || !row.hold_until) throw new HttpError(422, 'O tempo para pagar esta reserva acabou. Escolha o horário de novo.');
  const price = Number(row.price_cents);
  if (price < MIN_CENTS) throw new HttpError(422, 'Não há valor a cobrar nesta reserva.');
  const description = `Reserva ${row.code} — ${row.room_name}, ${row.date.split('-').reverse().join('/')} ${row.start_time}`;
  return payHeldPix({ actor, rules, userId: Number(row.user_id), kind: 'booking', description, bookings: [{ id: Number(bookingId), cents: price }], expiresAt: row.hold_until, method, document, phone });
}

/** Paga o carrinho inteiro (todas as reservas seguradas do cliente) com um Pix só. */
export async function payCartDirect({ actor, userId, method, document, phone }) {
  await releaseExpiredHolds();
  const rules = await getSettings();
  if (actor.role !== 'admin' && Number(actor.id) !== Number(userId)) throw new HttpError(403, 'Você só pode pagar o seu carrinho.');
  await extendCartHolds(userId, rules);
  const rows = await cartRows(userId);
  if (!rows.length) throw new HttpError(422, 'Seu carrinho está vazio (ou o tempo das reservas acabou).');
  const total = rows.reduce((a, r) => a + Number(r.price_cents), 0);
  if (total < MIN_CENTS) throw new HttpError(422, 'Não há valor a cobrar no carrinho.');
  const expiresAt = rows.reduce((min, r) => (r.hold_until < min ? r.hold_until : min), rows[0].hold_until);
  return payHeldPix({
    actor, rules, userId, kind: 'cart', description: `Carrinho: ${rows.length} reserva${rows.length === 1 ? '' : 's'}`,
    bookings: rows.map((r) => ({ id: Number(r.id), cents: Number(r.price_cents) })), expiresAt, method, document, phone,
  });
}

/** Gera o Pix de uma ou mais reservas seguradas; reaproveita o QR code se for exatamente o mesmo conjunto. */
async function payHeldPix({ actor, rules, userId, kind, description, bookings, expiresAt, method, document, phone }) {
  if (!onlinePaymentsReady(rules)) throw new HttpError(422, 'O pagamento online não está ativado.');
  if (method !== 'pix' || !onlineMethods(rules).includes('pix')) throw new HttpError(422, 'Esta forma de pagamento não está disponível.');

  const doc = digits(document || '');
  if (!(isValidCpf(doc) || isValidCnpj(doc))) throw new HttpError(422, 'Informe um CPF ou CNPJ válido.');
  const ph = parsePhone(phone);
  if (!ph) throw new HttpError(422, 'Informe um celular com DDD.');

  // Guarda CPF e telefone no cadastro para o próximo pagamento.
  await db.run('UPDATE users SET document = ?, phone = ?, updated_at = ? WHERE id = ?', [doc, `(${ph.area_code}) ${ph.number}`, nowStamp(), userId]);

  const items = { bookings: bookings.map((b) => ({ id: b.id, part: 'price', cents: b.cents })), receivables: [] };
  const key = JSON.stringify(items);
  const total = bookings.reduce((a, b) => a + b.cents, 0);

  // Pix já gerado e ainda válido para exatamente isto: mostra o mesmo QR em vez de criar outra cobrança.
  const open = await db.query(
    "SELECT id, items FROM online_payments WHERE kind = ? AND user_id = ? AND status = 'pending' AND pix_qr_code IS NOT NULL AND expires_at > ?",
    [kind, userId, nowLocal().stamp],
  );
  const same = open.find((e) => JSON.stringify(parseItems(e)) === key);
  if (same) return syncPayment(same.id);

  const user = await db.get('SELECT id, name, email, document, phone, asaas_customer_id FROM users WHERE id = ?', [userId]);
  const customer = await ensureCustomer(user);

  const now = nowStamp();
  const created = await db.run(
    `INSERT INTO online_payments (user_id, provider, kind, description, items, amount_cents, status, created_by, created_at, updated_at)
     VALUES (?, 'asaas', ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [userId, kind, description, key, total, actor.id, now, now],
  );
  const id = created.insertId;

  try {
    const payment = await createPayment({
      customer,
      billingType: 'PIX',
      amount_cents: total,
      dueDate: nowLocal().date,
      description: `${description} — ${rules.business_name}`,
      externalReference: `HZ-${id}`,
    });
    const qr = await getPixQrCode(payment.id);
    if (!qr?.payload) throw new HttpError(502, 'O Asaas não devolveu o código do Pix.');
    await db.run(
      'UPDATE online_payments SET provider_order_id = ?, checkout_url = ?, pix_qr_code = ?, expires_at = ?, updated_at = ? WHERE id = ?',
      [payment.id, payment.invoiceUrl ?? null, qr.payload, expiresAt, nowStamp(), id],
    );
  } catch (err) {
    await db.run('DELETE FROM online_payments WHERE id = ?', [id]);
    throw err;
  }

  return syncPayment(id); // confirma direto no Asaas; se já está pago, as reservas são confirmadas aqui
}

/* ---------------- consultas ---------------- */

export async function listPayments({ status = 'all', limit = 100 } = {}) {
  const rows = await db.query(
    `SELECT p.*, u.name AS user_name, u.email AS user_email FROM online_payments p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC LIMIT ?`,
    [Math.min(limit, 300)],
  );
  const list = rows.map(presentPayment);
  if (status === 'all') return list;
  if (status === 'review') return list.filter((p) => p.needs_review);
  return list.filter((p) => p.display_status === status);
}

export async function getPaymentFor(actor, id) {
  const row = await paymentRow(id);
  if (!row || (actor.role !== 'admin' && Number(row.user_id) !== Number(actor.id))) throw new HttpError(404, 'Pagamento não encontrado.');
  return row;
}

/** Situação da integração para a tela de configurações (nunca devolve a chave). */
export function gatewayStatus() {
  const token = config.asaas.webhookToken;
  return {
    api_key_configured: asaasConfigured(),
    mode: asaasMode(),
    webhook_token_configured: Boolean(token),
    webhook_url: `${config.appUrl}/api/webhooks/asaas`,
    api_url: asaasConfigured() ? asaasBaseUrl() : null,
  };
}
