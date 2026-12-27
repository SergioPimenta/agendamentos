import { db } from '../db/index.js';
import { nowLocal, nowStamp } from '../utils/time.js';

/**
 * Política de cancelamento e alteração (vale para o cliente; a recepção decide caso a caso):
 *  - com `cancel_min_hours` (24h) ou mais de antecedência: sem custo;
 *  - entre `cancel_mid_hours` (12h) e esse prazo: retenção de `cancel_mid_fee_pct`% do valor (30%);
 *  - com menos de `cancel_mid_hours`: retenção de `cancel_low_fee_pct`% (60%).
 * Reserva paga cancelada volta como crédito no banco de horas já descontada da retenção; o que ainda não foi pago
 * (e a alteração de horário) vira um lançamento a receber com o valor da taxa.
 */

/** Percentual retido para quem cancela/altera `minutesToStart` minutos antes do início. */
export function retentionPct(minutesToStart, rules) {
  const free = Number(rules.cancel_min_hours ?? 24) * 60;
  const mid = Number(rules.cancel_mid_hours ?? 12) * 60;
  if (minutesToStart >= free) return 0;
  if (minutesToStart >= Math.min(mid, free)) return Number(rules.cancel_mid_fee_pct ?? 30);
  return Number(rules.cancel_low_fee_pct ?? 60);
}

export const feeCents = (priceCents, pct) => Math.round((Number(priceCents) * pct) / 100);

/** Lança a taxa a receber do cliente. `ref` evita lançar duas vezes a mesma taxa. Devolve true se criou. */
export async function createFeeReceivable({ userId, cents, description, ref, conn = db }) {
  if (cents <= 0) return false;
  if (await conn.get('SELECT id FROM receivables WHERE ref = ?', [ref])) return false;
  await conn.run(
    `INSERT INTO receivables (user_id, description, category, amount_cents, due_date, status, ref, created_at, updated_at)
     VALUES (?, ?, 'Taxas de cancelamento', ?, ?, 'pending', ?, ?, ?)`,
    [userId, description.slice(0, 160), cents, nowLocal().date, ref.slice(0, 60), nowStamp(), nowStamp()],
  );
  return true;
}
