import { useState } from 'react';
import { CheckCircle2, Copy, PlugZap, XCircle } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Badge, useToast } from '../../components/ui/Feedback';
import { Input, Switch } from '../../components/ui/Form';
import { Card, CardHeader } from '../../components/ui/Misc';
import { useApi } from '../../hooks/useApi';
import { api } from '../../services/api';
import type { AdminSettings, GatewayStatus } from '../../types';

const METHODS = [
  { id: 'pix', label: 'Pix' },
  { id: 'credit_card', label: 'Cartão de crédito' },
  { id: 'boleto', label: 'Boleto' },
];

const Check = ({ ok, children }: { ok: boolean; children: React.ReactNode }) => (
  <li className="flex items-center gap-2.5 text-[13.5px] text-ink">
    {ok ? <CheckCircle2 size={18} className="shrink-0 text-sage-700" /> : <XCircle size={18} className="shrink-0 text-rose" />}
    {children}
  </li>
);

/** Configuração dos pagamentos online. As chaves ficam no servidor (.env); aqui só se liga e ajusta. */
export function AsaasSettingsCard({ s, setS, onSave, saving }: { s: AdminSettings; setS: (s: AdminSettings) => void; onSave: () => void; saving: boolean }) {
  const toast = useToast();
  const gw = useApi(() => api.get<GatewayStatus>('/admin/finance/gateway'), []);
  const [testing, setTesting] = useState(false);
  const g = gw.data;
  const methods = (s.online_methods || '').split(',').filter(Boolean);

  const toggleMethod = (id: string) => {
    const next = methods.includes(id) ? methods.filter((m) => m !== id) : [...methods, id];
    setS({ ...s, online_methods: METHODS.map((m) => m.id).filter((m) => next.includes(m)).join(',') });
  };

  const test = async () => {
    setTesting(true);
    try {
      const r = await api.post<{ ok: boolean; mode: string }>('/admin/finance/gateway/test');
      toast.success(`Conexão com o Asaas funcionando (${r.mode === 'sandbox' ? 'ambiente de testes' : 'produção'}).`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Não foi possível conectar.');
    } finally {
      setTesting(false);
    }
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast.success('Copiado.'); } catch { toast.error('Não foi possível copiar.'); }
  };

  return (
    <Card className="xl:col-span-2">
      <CardHeader
        title="Pagamentos online (Asaas)"
        subtitle="O cliente paga a fatura com Pix, cartão ou boleto e a baixa acontece sozinha no Financeiro."
        action={g && <Badge tone={g.mode === 'production' ? 'sage' : g.mode === 'none' ? 'mist' : 'amber'}>{g.mode === 'production' ? 'Produção' : g.mode === 'sandbox' ? 'Ambiente de testes' : 'Sem chave'}</Badge>}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col gap-5">
          <ul className="flex flex-col gap-2.5 rounded-2xl bg-sand/60 p-4">
            <Check ok={!!g?.api_key_configured}>Chave de API no servidor <span className="text-stone">(ASAAS_API_KEY)</span></Check>
            <Check ok={!!g?.webhook_token_configured}>Token do webhook no servidor <span className="text-stone">(ASAAS_WEBHOOK_TOKEN)</span></Check>
          </ul>
          {g && (!g.api_key_configured || !g.webhook_token_configured) && (
            <p className="rounded-xl bg-amber-dim px-4 py-3 text-[12.5px] leading-relaxed text-amber">
              Defina essas variáveis no servidor (Hostinger → variáveis de ambiente, ou <code>server/.env</code>) e reinicie. A chave fica no painel do Asaas, em Integrações → Chaves de API. Elas não são digitadas aqui para que nunca fiquem expostas.
            </p>
          )}

          {g?.mode === 'sandbox' && (
            <p className="rounded-xl bg-amber-dim px-4 py-3 text-[12.5px] leading-relaxed text-amber">
              A chave é do <strong>ambiente de testes</strong> do Asaas: as cobranças não são reais. Para cobrar clientes de verdade, troque pela chave de produção.
            </p>
          )}

          <Switch
            checked={s.online_enabled}
            onChange={(v) => setS({ ...s, online_enabled: v })}
            disabled={!g?.api_key_configured}
            label="Aceitar pagamento online"
            description="Mostra o botão “Pagar” para o cliente e o “Cobrar online” para a administração."
          />

          <div className="flex flex-col gap-4 rounded-2xl border border-ink/8 p-4">
            <Switch
              checked={s.pay_on_booking}
              onChange={(v) => setS({ ...s, pay_on_booking: v })}
              disabled={!g?.api_key_configured}
              label="Cobrar no ato da reserva"
              description="O cliente paga com Pix (QR code) no próprio popup de reserva, ou segue para a fatura do Asaas para pagar no cartão, e a reserva só é confirmada depois do pagamento. Quem tem horas incluídas no plano não paga. Reservas recorrentes seguem na fatura mensal."
            />
            {s.pay_on_booking && (
              <Input label="Tempo para pagar (min)" type="number" min={5} max={60} value={s.booking_hold_minutes} onChange={(e) => setS({ ...s, booking_hold_minutes: Number(e.target.value) })} hint="O horário fica guardado por esse tempo. Se o pagamento não acontecer, ele é liberado sozinho." />
            )}
            <Input label="Tempo no carrinho (min)" type="number" min={5} max={180} value={s.cart_hold_minutes} onChange={(e) => setS({ ...s, cart_hold_minutes: Number(e.target.value) })} hint="O cliente pode juntar várias reservas no carrinho e pagar de uma vez. Cada horário fica guardado por esse tempo; se o pagamento não acontecer, é liberado sozinho. Vale com o pagamento online ligado." />
          </div>

          <div>
            <p className="mb-2 text-[12px] font-semibold tracking-wide text-ink">Formas de pagamento aceitas</p>
            <div className="flex flex-wrap gap-x-6 gap-y-2">
              {METHODS.map((m) => (
                <label key={m.id} className="flex cursor-pointer items-center gap-2.5 text-[13.5px] text-ink">
                  <input type="checkbox" className="h-4 w-4 accent-sage-700" checked={methods.includes(m.id)} onChange={() => toggleMethod(m.id)} />
                  {m.label}
                </label>
              ))}
            </div>
            {methods.length === 0 && <p className="mt-2 text-[12px] text-rose">Escolha ao menos uma forma de pagamento.</p>}
          </div>

          <Input label="Validade do link (min)" type="number" min={30} max={10080} value={s.online_expires_minutes} onChange={(e) => setS({ ...s, online_expires_minutes: Number(e.target.value) })} hint="1440 = 24 horas. O vencimento no Asaas é o dia em que o link expira." />

          <div className="flex flex-wrap gap-3">
            <Button loading={saving} disabled={methods.length === 0} onClick={onSave}>Salvar pagamentos online</Button>
            <Button variant="secondary" icon={<PlugZap size={16} />} loading={testing} disabled={!g?.api_key_configured} onClick={test}>Testar conexão</Button>
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-2xl border border-ink/8 p-5">
          <p className="text-[13.5px] font-semibold text-ink">Webhook (confirmação automática)</p>
          <p className="text-[12.5px] leading-relaxed text-stone">
            No painel do Asaas, em Integrações → Webhooks, cadastre o endereço abaixo. No campo <strong>Token de autenticação</strong>, coloque o mesmo valor de
            <code> ASAAS_WEBHOOK_TOKEN</code>, e marque os eventos de cobrança (<code>PAYMENT_CONFIRMED</code>, <code>PAYMENT_RECEIVED</code>,
            <code> PAYMENT_OVERDUE</code>, <code>PAYMENT_DELETED</code>, <code>PAYMENT_REFUNDED</code>).
            Sem isso o pagamento ainda é confirmado quando o cliente volta ao sistema, ou pelo botão “Atualizar” em Financeiro → Pagamentos online.
          </p>
          {g?.webhook_url && (
            <div className="flex gap-2">
              <input readOnly value={g.webhook_url} onFocus={(e) => e.currentTarget.select()} aria-label="Endereço do webhook" className="min-w-0 flex-1 rounded-xl border border-ink/12 bg-sand/50 px-3.5 py-2.5 text-[12.5px] text-ink outline-none" />
              <Button size="sm" variant="soft" icon={<Copy size={14} />} onClick={() => copy(g.webhook_url)}>Copiar</Button>
            </div>
          )}
          <p className="text-[12px] leading-relaxed text-stone-light">
            O endereço precisa ser público (em produção, o domínio do sistema com HTTPS). O sistema nunca confia só no conteúdo recebido: antes de dar baixa, confirma o pagamento direto no Asaas. O Asaas exige CPF ou CNPJ do cliente para cobrar.
          </p>
        </div>
      </div>
    </Card>
  );
}
