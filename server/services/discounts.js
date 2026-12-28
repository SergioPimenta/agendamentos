import { db } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { nowLocal, nowStamp } from '../utils/time.js';
import { CONSUMING, inList } from './availability.js';

/**
 * Desconto manual dado pela recepção a um cliente:
 *  - percentual (sobre o valor a pagar da reserva) ou valor fixo (por reserva, até o valor dela);
 *  - vale até `expires_on` (inclusive), por no máximo `max_uses` reservas, nas salas marcadas (vazio = todas);
 *  - entra depois do desconto do plano e só onde há algo a pagar (horas do plano e pacotes não recebem desconto).
 * Cada reserva guarda o desconto usado (discount_id) e o quanto abateu (discount_cents): os usos são contados a partir
 * das reservas ativas, então cancelar uma reserva devolve o uso.
 */

export const parseRoomIds = (s) => String(s || '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0);

async function usesOf(conn, discountId, excludeBookingId = null) {
  const row = await conn.get(
    `SELECT COUNT(*) AS n FROM bookings WHERE discount_id = ? AND status IN (${inList(CONSUMING)})${excludeBookingId ? ' AND id <> ?' : ''}`,
    excludeBookingId ? [discountId, excludeBookingId] : [discountId],
  );
  return Number(row.n);
}

function statusOf(row, used, today) {
  if (!Number(row.active)) return 'cancelled';
  if (row.expires_on < today) return 'expired';
  if (used >= Number(row.max_uses)) return 'exhausted';
  return 'active';
}

export function presentDiscount(row, used, today = nowLocal().date) {
  return {
    id: Number(row.id),
    user_id: Number(row.user_id),
    kind: row.kind,
    percent: Number(row.percent),
    amount_cents: Number(row.amount_cents),
    max_uses: Number(row.max_uses),
    used,
    expires_on: row.expires_on,
    room_ids: parseRoomIds(row.room_ids),
    note: row.note || '',
    status: statusOf(row, used, today),
    created_at: row.created_at,
  };
}

export async function listDiscounts(userId, conn = db) {
  const rows = await conn.query('SELECT * FROM client_discounts WHERE user_id = ? ORDER BY id DESC', [userId]);
  const today = nowLocal().date;
  return Promise.all(rows.map(async (r) => presentDiscount(r, await usesOf(conn, r.id), today)));
}

export async function createDiscount({ userId, actorId, kind, percent, amountCents, maxUses, expiresOn, roomIds, note }) {
  if (!(await db.get('SELECT id FROM users WHERE id = ?', [userId]))) throw new HttpError(404, 'Cliente não encontrado.');
  if (expiresOn < nowLocal().date) throw new HttpError(422, 'O prazo do desconto não pode estar no passado.');
  const ids = [...new Set(roomIds)];
  if (ids.length) {
    const found = await db.query(`SELECT id FROM rooms WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
    if (found.length !== ids.length) throw new HttpError(422, 'Sala inválida.');
  }
  const r = await db.run(
    `INSERT INTO client_discounts (user_id, kind, percent, amount_cents, max_uses, expires_on, room_ids, note, active, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [userId, kind, kind === 'percent' ? percent : 0, kind === 'fixed' ? amountCents : 0, maxUses, expiresOn, ids.join(','), (note || '').slice(0, 200), actorId, nowStamp()],
  );
  const row = await db.get('SELECT * FROM client_discounts WHERE id = ?', [r.insertId]);
  return presentDiscount(row, 0);
}

export async function cancelDiscount(id) {
  const r = await db.run('UPDATE client_discounts SET active = 0 WHERE id = ?', [id]);
  if (!r.changes) throw new HttpError(404, 'Desconto não encontrado.');
}

/**
 * Melhor desconto manual para uma reserva: o que mais abate entre os que estão no prazo, com usos sobrando
 * e valendo para a sala. `excludeBookingId` tira da conta a própria reserva que está sendo recalculada.
 * Devolve { id, cents } ou null.
 */
export async function bestDiscount(conn, { userId, roomId, baseCents, excludeBookingId = null }) {
  if (baseCents <= 0) return null;
  const today = nowLocal().date;
  const rows = await conn.query('SELECT * FROM client_discounts WHERE user_id = ? AND active = 1 AND expires_on >= ?', [userId, today]);
  let best = null;
  for (const d of rows) {
    const rooms = parseRoomIds(d.room_ids);
    if (rooms.length && !rooms.includes(Number(roomId))) continue;
    if ((await usesOf(conn, d.id, excludeBookingId)) >= Number(d.max_uses)) continue;
    const cents = d.kind === 'fixed'
      ? Math.min(Number(d.amount_cents), baseCents)
      : Math.round((baseCents * Number(d.percent)) / 100);
    if (cents > 0 && (!best || cents > best.cents)) best = { id: Number(d.id), cents };
  }
  return best;
}
