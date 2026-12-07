import crypto from 'crypto';
import { config } from '../config.js';
import { db } from '../db/index.js';
import { HttpError } from '../utils/http.js';
import { isPlaceholderEmail } from '../utils/email.js';
import { TZ, addDays, nowLocal, nowStamp } from '../utils/time.js';

/**
 * Assinatura eletrônica dos contratos pelo Autentique (API GraphQL v2).
 *  - O admin anexa o PDF do contrato; o sistema envia ao Autentique, que avisa o cliente por e-mail.
 *  - O Autentique avisa por webhook cada visualização, assinatura e recusa. O conteúdo do aviso nunca é confiado:
 *    ele só indica QUAL documento mudou; o estado vem de uma nova consulta à API.
 *  - Estados do envio: pending (aguardando) · viewed (aberto) · signed (assinado) · rejected (recusado).
 * Docs: https://docs.autentique.com.br/api
 */

export const apiConfigured = () => Boolean(config.autentique.token);
export const webhookConfigured = () => Boolean(config.autentique.webhookToken);

export const MAX_PDF_BYTES = 20 * 1024 * 1024; // limite do plano profissional do Autentique

/* ---------------- cliente GraphQL ---------------- */

let lastCall = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Mensagem curta e segura (nunca inclui o token) a partir da resposta do Autentique. */
const apiError = (what, detail) => new Error(`Autentique: ${what}${detail ? ` — ${String(detail).slice(0, 220)}` : ''}`);

/** Chamada GraphQL. Com `file`, envia em multipart (graphql-multipart-request-spec). Respeita 60 chamadas por minuto. */
async function gql(query, variables = {}, file = null, retried = false) {
  if (!apiConfigured()) throw new Error('A API do Autentique não está configurada (AUTENTIQUE_TOKEN).');
  const wait = lastCall + config.autentique.minIntervalMs - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();

  const headers = { Authorization: `Bearer ${config.autentique.token}`, Accept: 'application/json' };
  let body;
  if (file) {
    const form = new FormData();
    form.append('operations', JSON.stringify({ query, variables: { ...variables, file: null } }));
    form.append('map', JSON.stringify({ file: ['variables.file'] }));
    form.append('file', new Blob([file.buffer], { type: 'application/pdf' }), file.filename);
    body = form;
  } else {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify({ query, variables });
  }

  let res;
  try {
    res = await fetch(config.autentique.apiUrl, { method: 'POST', headers, body, signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw apiError('sem resposta do servidor', err instanceof Error ? err.message : '');
  }
  if (res.status === 429 && !retried) {
    await sleep(15_000);
    return gql(query, variables, file, true);
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* resposta que não é JSON */ }
  const gqlMessage = json?.errors?.[0]?.message;
  if (!res.ok || gqlMessage) throw apiError(`resposta ${res.status}`, gqlMessage || json?.message || text);
  return json?.data ?? null;
}

/** Testa o token lendo o usuário atual. */
export async function testConnection() {
  const data = await gql('query { me { id name email } }');
  return { ok: true, name: data?.me?.name ?? '', email: data?.me?.email ?? '' };
}

/* ---------------- apresentação ---------------- */

export const presentSignature = (r) => ({
  id: Number(r.id),
  contract_id: Number(r.contract_id),
  document_name: r.document_name,
  signer_name: r.signer_name,
  signer_email: r.signer_email,
  sign_link: r.sign_link || null,
  status: r.status,
  sandbox: Boolean(Number(r.sandbox)),
  viewed_at: r.viewed_at ?? '',
  signed_at: r.signed_at ?? '',
  rejected_at: r.rejected_at ?? '',
  created_at: r.created_at,
});

export async function signaturesOf(contractId) {
  return (await db.query('SELECT * FROM contract_signatures WHERE contract_id = ? ORDER BY id DESC', [contractId])).map(presentSignature);
}

/** "2026-11-16T13:05:00.000000Z" → "2026-11-16 10:05:00" no horário local do sistema. */
function localStamp(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/* ---------------- envio ---------------- */

// `sandbox: true` vai direto na consulta (é um valor fixo da configuração, não vem de nenhum dado de usuário).
const createMutation = (sandbox) => `mutation ($document: DocumentInput!, $signers: [SignerInput!]!, $file: Upload!) {
  createDocument(document: $document, signers: $signers, file: $file${sandbox ? ', sandbox: true' : ''}) {
    id name signatures { public_id name email link { short_link } }
  }
}`;

/** Confere que é um PDF de verdade (não confia só na extensão nem no tipo informado pelo navegador). */
export function assertPdf(file) {
  if (!file?.buffer?.length) throw new HttpError(422, 'Anexe o PDF do contrato.');
  if (file.buffer.length > MAX_PDF_BYTES) throw new HttpError(422, 'O PDF passa de 20 MB.');
  if (file.buffer.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(422, 'O arquivo não é um PDF válido.');
}

const cleanName = (s) => String(s ?? '').replace(/[^\p{L}\p{N} ._()-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

/**
 * Envia o PDF do contrato para o cliente assinar.
 * Assina quem é o cliente do contrato (nome e e-mail do cadastro), a menos que o admin informe outro e-mail.
 */
export async function sendContractForSignature({ contractId, file, signerName, signerEmail, message, actorId }) {
  if (!apiConfigured()) throw new HttpError(422, 'Defina AUTENTIQUE_TOKEN no servidor para enviar contratos para assinatura.');
  assertPdf(file);
  const contract = await db.get('SELECT c.id, c.kind, u.name, u.email FROM contracts c JOIN users u ON u.id = c.user_id WHERE c.id = ?', [contractId]);
  if (!contract) throw new HttpError(404, 'Contrato não encontrado.');

  const email = String(signerEmail || (isPlaceholderEmail(contract.email) ? '' : contract.email) || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || isPlaceholderEmail(email)) throw new HttpError(422, 'O cliente não tem e-mail válido. Informe o e-mail de quem vai assinar.');
  const name = cleanName(signerName || contract.name);
  if (!name) throw new HttpError(422, 'Informe o nome de quem vai assinar.');

  const sandbox = config.autentique.sandbox;
  const docName = `Contrato · ${cleanName(contract.kind) || 'Contrato'} · ${name}`.slice(0, 160);
  const msg = String(message ?? '').trim().slice(0, 500);

  let created;
  try {
    const data = await gql(
      createMutation(sandbox),
      { document: { name: docName, ...(msg ? { message: msg } : {}) }, signers: [{ email, name, action: 'SIGN' }] },
      { buffer: file.buffer, filename: `${docName.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 80) || 'contrato'}.pdf` },
    );
    created = data?.createDocument;
  } catch (err) {
    await logEvent({ kind: 'envio', documentId: null, status: 'error', message: `Contrato ${contractId}: ${err instanceof Error ? err.message : String(err)}` });
    throw new HttpError(502, err instanceof Error ? err.message : 'Não foi possível enviar ao Autentique.');
  }
  if (!created?.id) throw new HttpError(502, 'O Autentique não devolveu o documento criado.');

  const sig = created.signatures?.find((s) => String(s.email ?? '').toLowerCase() === email) ?? created.signatures?.[0] ?? {};
  const stamp = nowStamp();
  const r = await db.run(
    `INSERT INTO contract_signatures (contract_id, document_id, document_name, signer_name, signer_email, signer_public_id, sign_link, status, sandbox, sent_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
    [contractId, String(created.id), docName, name, email, sig.public_id ?? null, sig.link?.short_link ?? null, sandbox ? 1 : 0, actorId ?? null, stamp, stamp],
  );
  await logEvent({ kind: 'envio', documentId: created.id, status: 'ok', message: `Contrato ${contractId} enviado para ${email}${sandbox ? ' (sandbox)' : ''}.` });
  return presentSignature(await db.get('SELECT * FROM contract_signatures WHERE id = ?', [Number(r.insertId)]));
}

/* ---------------- estado e arquivos ---------------- */

// O id vem do próprio Autentique (gravado no envio); JSON.stringify garante o texto entre aspas.
const documentQuery = (documentId) => `query {
  document(id: ${JSON.stringify(String(documentId))}) {
    id name
    files { original signed pades }
    signatures { public_id name email link { short_link } viewed { created_at } signed { created_at } rejected { created_at } }
  }
}`;

async function fetchDocument(documentId) {
  const data = await gql(documentQuery(documentId));
  if (!data?.document) throw apiError('documento não encontrado');
  return data.document;
}

/** Relê o documento no Autentique e grava o estado. Quando assinado, preenche a data de assinatura do contrato. */
export async function refreshSignature(row) {
  const doc = await fetchDocument(row.document_id);
  const sigs = doc.signatures ?? [];
  const mine = sigs.find((s) => s.public_id && s.public_id === row.signer_public_id) ?? sigs.find((s) => String(s.email ?? '').toLowerCase() === row.signer_email) ?? sigs[0];
  const viewedAt = localStamp(mine?.viewed?.created_at);
  const signedAt = localStamp(mine?.signed?.created_at);
  const rejectedAt = localStamp(mine?.rejected?.created_at);
  const status = rejectedAt ? 'rejected' : signedAt ? 'signed' : viewedAt ? 'viewed' : 'pending';

  await db.run(
    'UPDATE contract_signatures SET status = ?, viewed_at = ?, signed_at = ?, rejected_at = ?, signer_public_id = COALESCE(signer_public_id, ?), sign_link = COALESCE(?, sign_link), updated_at = ? WHERE id = ?',
    [status, viewedAt, signedAt, rejectedAt, mine?.public_id ?? null, mine?.link?.short_link ?? null, nowStamp(), row.id],
  );
  if (status === 'signed') {
    await db.run("UPDATE contracts SET signed_at = ?, updated_at = ? WHERE id = ? AND (signed_at IS NULL OR signed_at = '')", [signedAt.slice(0, 10), nowStamp(), row.contract_id]);
  }
  return { status, changed: status !== row.status, files: doc.files ?? {} };
}

/** Endereços para baixar o PDF original e o assinado (o Autentique gera links temporários: peça na hora de baixar). */
export async function fileLinks(signatureId) {
  const row = await db.get('SELECT * FROM contract_signatures WHERE id = ?', [signatureId]);
  if (!row) throw new HttpError(404, 'Envio não encontrado.');
  const doc = await fetchDocument(row.document_id).catch((err) => { throw new HttpError(502, err.message); });
  return { original: doc.files?.original ?? null, signed: row.status === 'signed' ? (doc.files?.signed ?? null) : null };
}

/* ---------------- registro ---------------- */

async function logEvent({ eventId = null, kind, documentId = null, status, message, payload = null }) {
  try {
    await db.run(
      'INSERT INTO autentique_events (event_id, kind, document_id, status, message, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [eventId ? String(eventId).slice(0, 80) : null, kind.slice(0, 40), documentId ? String(documentId).slice(0, 80) : null, status, String(message || '').slice(0, 400), payload ? JSON.stringify(payload).slice(0, 20_000) : null, nowStamp()],
    );
  } catch (err) {
    console.error('[autentique] não foi possível registrar o evento', err instanceof Error ? err.message : err);
  }
}

const lastProblem = new Map();
/** Registra uma falha do webhook (no máximo um registro por tipo no intervalo). Nunca inclui o token. */
export async function logProblem({ kind, message, throttleMs = 0 }) {
  const now = Date.now();
  if (throttleMs && now - (lastProblem.get(kind) ?? 0) < throttleMs) return;
  lastProblem.set(kind, now);
  await logEvent({ kind, status: 'error', message });
}

export async function pruneEvents() {
  await db.run('DELETE FROM autentique_events WHERE created_at < ?', [`${addDays(nowLocal().date, -60)} 00:00:00`]);
}

/* ---------------- webhook ---------------- */

/** Confere a assinatura HMAC-SHA256 do corpo bruto (só quando AUTENTIQUE_WEBHOOK_SECRET está definido). */
export function verifyWebhookSignature(rawBody, header) {
  const secret = config.autentique.webhookSecret;
  if (!secret) return true;
  if (!rawBody || !header) return false;
  const given = String(header).trim().replace(/^sha256=/i, '').toLowerCase();
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const RELEVANT = new Set(['document.finished', 'document.updated', 'signature.viewed', 'signature.accepted', 'signature.rejected', 'signature.updated']);

/**
 * Trata um aviso. Só eventos que mudam o estado de um envio daqui provocam nova consulta à API.
 * Lança se a consulta falhar (a rota responde 5xx e o Autentique tenta de novo); eventos repetidos são ignorados.
 */
export async function handleWebhook(body) {
  const ev = body?.event ?? body ?? {};
  const type = String(ev.type ?? '');
  const data = ev.data ?? {};
  if (!RELEVANT.has(type)) return { handled: false, reason: 'tipo ignorado' };

  if (ev.id && await db.get("SELECT id FROM autentique_events WHERE event_id = ? AND status = 'ok'", [String(ev.id)])) return { handled: false, reason: 'repetido' };

  const documentId = type.startsWith('document.') ? data.id : (data.document?.id ?? data.document_id ?? null);
  const publicId = type.startsWith('signature.') ? (data.public_id ?? null) : null;
  let row = documentId ? await db.get('SELECT * FROM contract_signatures WHERE document_id = ?', [String(documentId)]) : null;
  if (!row && publicId) row = await db.get('SELECT * FROM contract_signatures WHERE signer_public_id = ?', [String(publicId)]);
  if (!row) return { handled: false, reason: 'documento de outro uso' }; // a conta pode ter documentos que não são contratos daqui

  try {
    const r = await refreshSignature(row);
    await logEvent({ eventId: ev.id, kind: type, documentId: row.document_id, status: 'ok', message: `Contrato ${row.contract_id}: ${r.status}${r.changed ? ' (atualizado)' : ''}.` });
    return { handled: true, status: r.status };
  } catch (err) {
    await logEvent({ eventId: ev.id, kind: type, documentId: row.document_id, status: 'error', message: err instanceof Error ? err.message : String(err), payload: body });
    throw err;
  }
}
