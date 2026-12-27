import { config } from '../config.js';
import { HttpError } from '../utils/http.js';

/**
 * Cliente mínimo da API v3 do Asaas (https://docs.asaas.com).
 *
 *  - Autenticação: cabeçalho `access_token` com a chave de API (só no servidor, nunca no navegador nem em log).
 *  - Cobrança: criamos um pagamento e o cliente paga na fatura hospedada do Asaas (`invoiceUrl`: Pix, cartão ou boleto),
 *    então nenhum dado de cartão passa pelo nosso servidor. Para Pix dentro do popup de reserva, pedimos o QR code do pagamento.
 *  - Valores trafegam em reais (decimal); internamente usamos centavos.
 */

const TIMEOUT_MS = 15_000;

export const asaasConfigured = () => Boolean(config.asaas.apiKey);

/** "sandbox" (conta de testes), "production" ou "none". */
export const asaasMode = () => {
  const { apiKey, env } = config.asaas;
  if (!apiKey) return 'none';
  if (env === 'sandbox' || env === 'production') return env;
  return apiKey.startsWith('$aact_hmlg_') ? 'sandbox' : 'production';
};

export const asaasBaseUrl = () => config.asaas.apiUrl || (asaasMode() === 'sandbox' ? 'https://api-sandbox.asaas.com/v3' : 'https://api.asaas.com/v3');

async function request(method, path, body) {
  if (!asaasConfigured()) throw new HttpError(503, 'O Asaas ainda não está configurado neste servidor.');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetch(`${asaasBaseUrl()}${path}`, {
      method,
      headers: {
        access_token: config.asaas.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'harmonizeoser-agendamentos/1.0',
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new HttpError(502, err.name === 'AbortError' ? 'O Asaas demorou demais para responder.' : 'Não foi possível falar com o Asaas.');
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* resposta sem JSON */ }

  if (!res.ok) {
    if (res.status === 401) throw new HttpError(502, 'O Asaas recusou a chave de acesso. Confira a ASAAS_API_KEY (e se ela é do mesmo ambiente: teste ou produção).');
    if (res.status === 404) throw new HttpError(404, 'O Asaas não encontrou o registro.');
    if (res.status === 429) throw new HttpError(502, 'O Asaas pediu para esperar um pouco (limite de chamadas). Tente de novo em instantes.');
    // Erros de validação vêm em `errors: [{ code, description }]`.
    const detail = Array.isArray(json?.errors) ? json.errors.map((e) => e.description).filter(Boolean).slice(0, 3).join(' ') : json?.message;
    console.error(`[asaas] ${method} ${path} → ${res.status}`);
    throw new HttpError(502, `O Asaas não aceitou a cobrança${detail ? `: ${String(detail).slice(0, 220)}` : '.'}`);
  }
  return json;
}

const reais = (cents) => Math.round(cents) / 100;
export const toCents = (value) => Math.round(Number(value ?? 0) * 100);

/** Cria o cliente no Asaas (o CPF/CNPJ é obrigatório lá). Devolve o id (cus_...). */
export async function createCustomer({ name, email, document, phone, externalReference }) {
  const body = { name: String(name).slice(0, 100), cpfCnpj: document, externalReference: externalReference ? String(externalReference) : undefined };
  if (email) body.email = String(email).slice(0, 100);
  if (phone) body.mobilePhone = phone;
  const c = await request('POST', '/customers', body);
  if (!c?.id) throw new HttpError(502, 'O Asaas não devolveu o cadastro do cliente.');
  return c.id;
}

/**
 * Cria a cobrança. `billingType`: UNDEFINED (o cliente escolhe na fatura), PIX, BOLETO ou CREDIT_CARD.
 * `dueDate` em AAAA-MM-DD. Devolve o pagamento do Asaas (id, invoiceUrl, status...).
 */
export async function createPayment({ customer, billingType = 'UNDEFINED', amount_cents, dueDate, description, externalReference, successUrl }) {
  const body = {
    customer,
    billingType,
    value: reais(amount_cents),
    dueDate,
    description: String(description).slice(0, 500),
    externalReference,
  };
  if (successUrl) body.callback = { successUrl, autoRedirect: true };
  const p = await request('POST', '/payments', body);
  if (!p?.id) throw new HttpError(502, 'O Asaas não devolveu a cobrança.');
  return p;
}

/** Consulta o pagamento direto no Asaas: é a fonte da verdade (não confiamos só no conteúdo do webhook). */
export const getPayment = (id) => request('GET', `/payments/${encodeURIComponent(id)}`);

/** QR code do Pix: { encodedImage, payload (copia e cola), expirationDate }. */
export const getPixQrCode = (id) => request('GET', `/payments/${encodeURIComponent(id)}/pixQrCode`);

/** Cancela (exclui) uma cobrança que ainda não foi paga. */
export const deletePayment = (id) => request('DELETE', `/payments/${encodeURIComponent(id)}`);

/** Teste de conexão: consulta o saldo só para validar a chave. */
export const pingAsaas = () => request('GET', '/finance/balance');

/** Asaas → nossas formas de pagamento. */
export const METHOD_MAP = { PIX: 'pix', BOLETO: 'boleto', CREDIT_CARD: 'cartao', DEBIT_CARD: 'cartao', TRANSFER: 'transferencia', DEPOSIT: 'transferencia', UNDEFINED: 'outro' };

/** Situações em que o dinheiro (ou a confirmação do cartão) já entrou. */
export const PAID_STATUSES = ['RECEIVED', 'CONFIRMED'];
/** Situações em que o pagamento foi devolvido ou contestado depois. */
export const REVERSED_STATUSES = ['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL'];
