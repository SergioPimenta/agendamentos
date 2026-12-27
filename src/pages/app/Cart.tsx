import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CalendarPlus, Clock, ShoppingCart, Trash2 } from 'lucide-react';
import { PaymentStep } from '../../components/booking/PaymentStep';
import { Button, LinkButton } from '../../components/ui/Button';
import { EmptyState, useToast } from '../../components/ui/Feedback';
import { Card, CardHeader, PageHeader } from '../../components/ui/Misc';
import { useCart } from '../../contexts/CartContext';
import { fmtDateLong, fmtDuration, fmtMoney, toMin } from '../../lib/format';
import { api } from '../../services/api';
import type { PaymentConfig } from '../../types';

export default function Cart() {
  const { cart, count, loading, refresh } = useCart();
  const toast = useToast();
  const navigate = useNavigate();
  const [cfg, setCfg] = useState<PaymentConfig | null>(null);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<PaymentConfig>('/payments/config').then(setCfg).catch(() => setCfg(null));
    void refresh();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Voltou para o carrinho vazio (tudo expirou ou foi removido): sai do modo de pagamento.
  useEffect(() => { if (!count) setPaying(false); }, [count]);

  const remove = async (id: number) => {
    setBusy(true);
    try {
      await api.post(`/bookings/${id}/release-hold`);
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível remover.');
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      await api.post('/cart/clear');
      await refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível esvaziar o carrinho.');
    } finally {
      setBusy(false);
    }
  };

  const until = cart.expires_at ? cart.expires_at.slice(11, 16) : null;

  return (
    <>
      <PageHeader
        eyebrow="Reservas"
        title="Carrinho"
        description="Junte várias reservas e pague todas de uma vez."
        actions={<LinkButton to="/app/reservar" variant="secondary"><CalendarPlus size={16} />Adicionar outra reserva</LinkButton>}
      />

      {!count ? (
        <EmptyState
          icon={<ShoppingCart size={22} />}
          title={loading ? 'Carregando…' : 'Seu carrinho está vazio'}
          description="Ao reservar uma sala, escolha “Adicionar ao carrinho” para juntar vários horários num pagamento só."
          action={<LinkButton to="/app/reservar"><CalendarPlus size={16} />Reservar sala</LinkButton>}
        />
      ) : paying && cfg ? (
        <Card>
          <CardHeader title="Pagamento" subtitle="Um pagamento só confirma todas as reservas do carrinho." />
          <PaymentStep
            cart={cart.bookings}
            config={cfg}
            onBusy={setBusy}
            onBack={() => setPaying(false)}
            onExpired={() => setPaying(false)}
            onCartPaid={(bs) => {
              toast.success(`Pagamento confirmado! ${bs.length} reserva${bs.length === 1 ? '' : 's'} confirmada${bs.length === 1 ? '' : 's'}.`);
              void refresh();
              navigate('/app/reservas');
            }}
          />
        </Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
          <Card padded={false}>
            <ul className="divide-y divide-ink/8">
              {cart.bookings.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-[16px] font-medium text-ink">{b.room.name}</p>
                    <p className="text-[13px] text-stone">{fmtDateLong(b.date)} · {b.start_time} às {b.end_time} · {fmtDuration(toMin(b.end_time) - toMin(b.start_time))}</p>
                  </div>
                  <p className="font-display text-[17px] font-medium text-ink">{fmtMoney(b.price_cents)}</p>
                  <button
                    type="button"
                    aria-label={`Remover ${b.room.name}, ${fmtDateLong(b.date)}`}
                    title="Remover do carrinho"
                    disabled={busy}
                    onClick={() => remove(b.id)}
                    className="cursor-pointer rounded-full p-2 text-stone transition-colors hover:bg-rose-dim hover:text-rose disabled:opacity-50"
                  >
                    <Trash2 size={17} />
                  </button>
                </li>
              ))}
            </ul>
          </Card>

          <aside className="flex flex-col gap-4 self-start rounded-[20px] bg-sand p-5 lg:sticky lg:top-8">
            <h3 className="font-display text-[16px] font-medium text-ink">Resumo</h3>
            <dl className="flex flex-col gap-1.5 text-[13px] text-stone">
              <div className="flex justify-between"><dt>{count} reserva{count === 1 ? '' : 's'}</dt><dd className="text-ink">{fmtMoney(cart.total_cents)}</dd></div>
            </dl>
            <div className="border-t border-ink/10 pt-4">
              <p className="text-[11px] font-semibold tracking-[0.12em] text-stone uppercase">Total</p>
              <p className="mt-1 font-display text-[28px] leading-none font-medium text-ink">{fmtMoney(cart.total_cents)}</p>
            </div>
            {until && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-dim px-3 py-2.5 text-[12px] leading-snug text-amber">
                <Clock size={14} className="mt-px shrink-0" />
                Os horários ficam guardados até {until} (o primeiro a vencer). Depois disso, são liberados.
              </p>
            )}
            <Button size="lg" disabled={!cfg || busy} onClick={() => setPaying(true)}>Pagar {fmtMoney(cart.total_cents)}</Button>
            <button type="button" onClick={clear} disabled={busy} className="cursor-pointer text-[13px] font-semibold text-stone hover:text-rose disabled:opacity-50">Esvaziar carrinho</button>
          </aside>
        </div>
      )}
    </>
  );
}
