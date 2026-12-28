import { useState, type FormEvent } from 'react';
import { BadgePercent, Plus, X } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Badge, Skeleton, useConfirm, useToast } from '../../components/ui/Feedback';
import { Input } from '../../components/ui/Form';
import { Modal } from '../../components/ui/Modal';
import { useApi } from '../../hooks/useApi';
import { cn } from '../../lib/cn';
import { addDays, fmtDateFull, fmtMoney, todayStr } from '../../lib/format';
import { api } from '../../services/api';
import type { ClientDiscount, Room } from '../../types';

const parseMoney = (s: string) => Math.round(parseFloat(s.replace(/\./g, '').replace(',', '.') || '0') * 100);

const STATUS: Record<ClientDiscount['status'], { label: string; tone: 'sage' | 'mist' | 'amber' | 'rose' }> = {
  active: { label: 'Ativo', tone: 'sage' },
  expired: { label: 'Expirado', tone: 'mist' },
  exhausted: { label: 'Usos esgotados', tone: 'amber' },
  cancelled: { label: 'Cancelado', tone: 'rose' },
};

const valueLabel = (d: ClientDiscount) => (d.kind === 'percent' ? `${d.percent}%` : `${fmtMoney(d.amount_cents)} por reserva`);

const blank = { kind: 'percent' as 'percent' | 'fixed', percent: '10', amount: '', maxUses: '1', expiresOn: '', allRooms: false, roomIds: [] as number[], note: '' };

/** Descontos manuais do cliente: valor, prazo, quantas reservas e em quais salas. */
export function DiscountsSection({ userId, discounts, canEdit, onChanged }: { userId: number; discounts: ClientDiscount[]; canEdit: boolean; onChanged: () => void }) {
  const toast = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const rooms = useApi(() => api.get<{ rooms: Room[] }>('/admin/rooms'), []);
  const roomName = (id: number) => rooms.data?.rooms.find((r) => r.id === id)?.name ?? `Sala ${id}`;

  const cancel = async (d: ClientDiscount) => {
    if (!(await confirm({ title: 'Cancelar este desconto?', description: 'Reservas já feitas com ele continuam com o valor que tinham. Daqui para frente ele não vale mais.', confirmLabel: 'Cancelar desconto', tone: 'danger' }))) return;
    try {
      await api.delete(`/admin/discounts/${d.id}`);
      toast.success('Desconto cancelado.');
      onChanged();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível cancelar.');
    }
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="font-display text-[17px] font-medium text-ink">Descontos</h3>
        {canEdit && <Button size="sm" variant="soft" icon={<Plus size={14} />} onClick={() => setOpen(true)}>Novo desconto</Button>}
      </div>
      {discounts.length === 0 ? (
        <p className="text-[13.5px] text-stone">Nenhum desconto manual para este cliente.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {discounts.map((d) => (
            <li key={d.id} className="rounded-2xl border border-ink/8 bg-cream px-4 py-3.5">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <p className="flex flex-wrap items-center gap-2 font-medium text-ink">
                  <BadgePercent size={15} className="text-sage-700" />{valueLabel(d)}
                  <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                </p>
                {canEdit && d.status === 'active' && (
                  <Button size="sm" variant="ghost" aria-label="Cancelar desconto" icon={<X size={14} />} onClick={() => cancel(d)} />
                )}
              </div>
              <p className="mt-1.5 text-[12.5px] text-stone">
                Válido até {fmtDateFull(d.expires_on)} · {d.used} de {d.max_uses} {d.max_uses === 1 ? 'uso' : 'usos'} ·{' '}
                {d.room_ids.length === 0 ? 'todas as salas' : d.room_ids.map(roomName).join(', ')}
              </p>
              {d.note && <p className="mt-1 text-[12.5px] text-stone-light">{d.note}</p>}
            </li>
          ))}
        </ul>
      )}
      <DiscountForm userId={userId} open={open} rooms={rooms.data?.rooms ?? null} onClose={() => setOpen(false)} onSaved={() => { setOpen(false); onChanged(); }} />
    </div>
  );
}

function DiscountForm({ userId, open, rooms, onClose, onSaved }: { userId: number; open: boolean; rooms: Room[] | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [f, setF] = useState(blank);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);

  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setError('');
      setF({ ...blank, expiresOn: addDays(todayStr(), 30) });
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!f.allRooms && f.roomIds.length === 0) {
      setError('Escolha ao menos uma sala ou marque "Todas as salas".');
      return;
    }
    setSaving(true);
    try {
      await api.post(`/admin/users/${userId}/discounts`, {
        kind: f.kind,
        percent: f.kind === 'percent' ? Number(f.percent) || 0 : 0,
        amount_cents: f.kind === 'fixed' ? parseMoney(f.amount) : 0,
        max_uses: Number(f.maxUses) || 0,
        expires_on: f.expiresOn,
        room_ids: f.allRooms ? [] : f.roomIds,
        note: f.note,
      });
      toast.success('Desconto cadastrado.');
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={saving}
      size="md"
      title="Novo desconto"
      subtitle="Vale nas próximas reservas pagas deste cliente, até o prazo ou o limite de usos."
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button loading={saving} onClick={() => (document.getElementById('discount-form') as HTMLFormElement)?.requestSubmit()}>Salvar</Button></>}
    >
      <form id="discount-form" onSubmit={submit} className="flex flex-col gap-6">
        {error && <div role="alert" className="rounded-xl border border-rose/25 bg-rose-dim px-4 py-3 text-[13px] text-rose">{error}</div>}

        <section className="flex flex-col gap-3">
          <div role="radiogroup" aria-label="Tipo de desconto" className="inline-flex w-fit rounded-full border border-ink/10 bg-cream p-1">
            {([['percent', 'Percentual (%)'], ['fixed', 'Valor fixo (R$)']] as const).map(([v, label]) => (
              <button
                key={v}
                type="button"
                role="radio"
                aria-checked={f.kind === v}
                onClick={() => setF({ ...f, kind: v })}
                className={cn('rounded-full px-4 py-2 text-[13px] font-semibold transition-colors', f.kind === v ? 'bg-sage-700 text-cream' : 'text-stone hover:text-ink')}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            {f.kind === 'percent'
              ? <Input label="Desconto (%)" required type="number" min={1} max={100} value={f.percent} onChange={(e) => setF({ ...f, percent: e.target.value })} hint="Sobre o valor a pagar de cada reserva." />
              : <Input label="Desconto (R$)" required inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} placeholder="30,00" hint="Abatido de cada reserva, até o valor dela." />}
            <Input label="Vale até" required type="date" min={todayStr()} value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} hint="Último dia para fazer a reserva." />
            <Input label="Nº de reservas" required type="number" min={1} max={999} value={f.maxUses} onChange={(e) => setF({ ...f, maxUses: e.target.value })} hint="Quantas reservas podem usar." />
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <h4 className="font-display text-[15px] font-medium text-ink">Salas</h4>
          <label className="flex w-fit cursor-pointer items-center gap-2.5 text-[13.5px] text-ink">
            <input type="checkbox" className="h-4 w-4 accent-sage-700" checked={f.allRooms} onChange={(e) => setF({ ...f, allRooms: e.target.checked })} />
            Todas as salas
          </label>
          {!f.allRooms && (!rooms ? <Skeleton className="h-[96px]" /> : (
            <ul className="grid gap-2 sm:grid-cols-2">
              {rooms.map((r) => {
                const on = f.roomIds.includes(r.id);
                return (
                  <li key={r.id}>
                    <label className={cn('flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 text-[13.5px] transition-colors', on ? 'border-sage-700 bg-sage-dim' : 'border-ink/12 hover:border-ink/30')}>
                      <input type="checkbox" className="h-4 w-4 accent-sage-700" checked={on} onChange={() => setF({ ...f, roomIds: on ? f.roomIds.filter((x) => x !== r.id) : [...f.roomIds, r.id] })} />
                      <span className="min-w-0 flex-1 truncate font-medium text-ink">{r.name}</span>
                      {!r.active && <Badge tone="mist">Inativa</Badge>}
                    </label>
                  </li>
                );
              })}
            </ul>
          ))}
        </section>

        <Input label="Observação (opcional)" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Ex.: cortesia de boas-vindas" hint="Só a recepção vê." />
      </form>
    </Modal>
  );
}
