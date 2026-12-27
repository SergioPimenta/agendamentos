import type { PublicSettings } from '../types';

type Policy = Pick<PublicSettings, 'cancel_min_hours' | 'cancel_mid_hours' | 'cancel_mid_fee_pct' | 'cancel_low_fee_pct'>;

/** Frase curta com as faixas de cancelamento/alteração, no texto que o cliente lê. */
export function cancellationSummary(s: Policy): string {
  const free = `Cancelamento ou alteração sem custo até ${s.cancel_min_hours}h antes do início`;
  if (!s.cancel_mid_fee_pct && !s.cancel_low_fee_pct) return `${free}.`;
  return `${free}; entre ${s.cancel_mid_hours}h e ${s.cancel_min_hours}h, retenção de ${s.cancel_mid_fee_pct}% do valor; com menos de ${s.cancel_mid_hours}h, retenção de ${s.cancel_low_fee_pct}%.`;
}

/** O que acontece com o dinheiro de uma reserva paga e cancelada. */
export function creditSummary(s: { bank_credit_days?: number; credit_max_reschedules?: number }): string {
  const days = s.bank_credit_days ? `válido por ${s.bank_credit_days} dias a partir da data da reserva` : 'sem validade';
  const max = s.credit_max_reschedules ? `, remanejável em até ${s.credit_max_reschedules} reservas` : '';
  return `Reserva paga e cancelada vira crédito no banco de horas (${days}${max}).`;
}
