import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

/* ---------- Autentique de mentira (GraphQL) ---------- */
const calls = [];
let docState = { viewed: null, signed: null, rejected: null };
let failQueries = false;
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('latin1');
    calls.push({ auth: req.headers.authorization, type: req.headers['content-type'] ?? '', raw });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (raw.includes('createDocument')) {
      return res.end(JSON.stringify({ data: { createDocument: { id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f', name: 'x', signatures: [{ public_id: 'pub-1', name: 'Cliente Assina', email: 'assina@exemplo.com', link: { short_link: 'https://assina.ae/abc' } }] } } }));
    }
    if (raw.includes('document(id:')) {
      if (failQueries) return res.end(JSON.stringify({ errors: [{ message: 'Instabilidade' }] }));
      return res.end(JSON.stringify({ data: { document: {
        id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f', name: 'x', files: { original: 'https://files/orig.pdf', signed: 'https://files/assinado.pdf', pades: null },
        signatures: [{ public_id: 'pub-1', name: 'Cliente Assina', email: 'assina@exemplo.com', link: { short_link: 'https://assina.ae/abc' }, ...docState }],
      } } }));
    }
    res.end('{"data":{}}');
  });
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));

process.env.SQLITE_PATH = ':memory:';
process.env.NODE_ENV = 'test';
process.env.ADMIN_PASSWORD = 'senha-admin-123';
process.env.SEED_DEMO = 'false';
process.env.AUTENTIQUE_TOKEN = 'token-autentique-de-teste';
process.env.AUTENTIQUE_API_URL = `http://127.0.0.1:${mock.address().port}/v2/graphql`;
process.env.AUTENTIQUE_WEBHOOK_TOKEN = 'segredo-autentique-de-teste';
process.env.AUTENTIQUE_WEBHOOK_SECRET = 'hmac-de-teste';
process.env.AUTENTIQUE_MIN_INTERVAL_MS = '0';
delete process.env.AUTENTIQUE_SANDBOX; // padrão: sandbox LIGADO
delete process.env.DB_HOST;

const { createApp } = await import('../index.js');
const { db } = await import('../db/index.js');

let server;
let base;
let admin;
let clientId;
let contractId;

const call = async (method, url, { token, body, form, headers } = {}) => {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
};

const pdfForm = (content = '%PDF-1.4\n%teste\n') => {
  const f = new FormData();
  f.append('file', new Blob([content], { type: 'application/pdf' }), 'contrato.pdf');
  return f;
};

const hook = (payload, { token = 'segredo-autentique-de-teste', secret = 'hmac-de-teste' } = {}) => {
  const raw = JSON.stringify(payload);
  const sig = secret == null ? undefined : crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return fetch(`${base}/api/webhooks/autentique/${token}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(sig ? { 'X-Autentique-Signature': sig } : {}) }, body: raw })
    .then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
};
const evento = (type, data, id = `ev-${Math.random()}`) => ({ id: 'wh', object: 'webhook', event: { id, object: 'event', type, data } });

before(async () => {
  const app = await createApp();
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  base = `http://localhost:${server.address().port}`;
  admin = (await call('POST', '/api/auth/login', { body: { email: 'admin@harmonizeoser.com.br', password: 'senha-admin-123' } })).body.token;
  const reg = await call('POST', '/api/auth/register', { body: { name: 'Cliente Assina', email: 'assina@exemplo.com', password: 'senha-forte-1' } });
  clientId = Number(reg.body.user.id);
  const c = await call('POST', '/api/admin/contracts', { token: admin, body: { user_id: clientId, kind: 'Cliente Mensalista', start_date: '2026-11-01' } });
  contractId = c.body.contract.id;
});
after(() => { server.close(); mock.close(); });

describe('Assinatura eletrônica (Autentique)', () => {
  it('recusa arquivo que não é PDF', async () => {
    const r = await call('POST', `/api/admin/contracts/${contractId}/signatures`, { token: admin, form: pdfForm('isto não é um pdf') });
    assert.equal(r.status, 422);
    assert.match(r.body.message, /PDF/);
    assert.equal(calls.length, 0, 'não deve chamar o Autentique');
  });

  it('envia o PDF em sandbox, com o token e o e-mail do cliente', async () => {
    const r = await call('POST', `/api/admin/contracts/${contractId}/signatures`, { token: admin, form: pdfForm() });
    assert.equal(r.status, 201);
    assert.equal(r.body.signature.status, 'pending');
    assert.equal(r.body.signature.sandbox, true);
    assert.equal(r.body.signature.signer_email, 'assina@exemplo.com');
    const c = calls.at(-1);
    assert.equal(c.auth, 'Bearer token-autentique-de-teste');
    assert.match(c.type, /multipart\/form-data/);
    assert.match(c.raw, /sandbox: true/);
    assert.match(c.raw, /%PDF-1\.4/);
    const list = await call('GET', `/api/admin/contracts/${contractId}/signatures`, { token: admin });
    assert.equal(list.body.signatures.length, 1);
    assert.equal(list.body.sandbox, true);
  });

  it('webhook: recusa token errado e assinatura HMAC errada ou ausente', async () => {
    assert.equal((await hook(evento('signature.accepted', {}), { token: 'errado' })).status, 404);
    assert.equal((await hook(evento('signature.accepted', {}), { secret: 'outro-segredo' })).status, 401);
    assert.equal((await hook(evento('signature.accepted', {}), { secret: null })).status, 401);
  });

  it('webhook: assinatura confirma pela API, atualiza o envio e a data de assinatura do contrato', async () => {
    docState = { viewed: { created_at: '2026-11-16T13:00:00.000000Z' }, signed: { created_at: '2026-11-16T13:05:00.000000Z' }, rejected: null };
    const r = await hook(evento('signature.accepted', { public_id: 'pub-1', document: { id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f' } }, 'ev-assinou'));
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'signed');
    const sig = (await call('GET', `/api/admin/contracts/${contractId}/signatures`, { token: admin })).body.signatures[0];
    assert.equal(sig.status, 'signed');
    assert.equal(sig.signed_at, '2026-11-16 10:05:00'); // horário de Brasília
    const row = await db.get('SELECT signed_at FROM contracts WHERE id = ?', [contractId]);
    assert.equal(row.signed_at, '2026-11-16');
    const files = await call('GET', `/api/admin/contracts/signatures/${sig.id}/files`, { token: admin });
    assert.equal(files.body.signed, 'https://files/assinado.pdf');
  });

  it('webhook: aviso repetido é ignorado e documento de outro uso não gera erro', async () => {
    const before = calls.length;
    const again = await hook(evento('signature.accepted', { public_id: 'pub-1', document: { id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f' } }, 'ev-assinou'));
    assert.equal(again.status, 200);
    assert.equal(again.body.reason, 'repetido');
    assert.equal(calls.length, before, 'não consulta a API de novo');
    const other = await hook(evento('document.finished', { id: 'doc-de-outra-coisa' }));
    assert.equal(other.status, 200);
    assert.equal(other.body.handled, false);
    assert.equal((await hook(evento('member.created', {}))).body.reason, 'tipo ignorado');
  });

  it('webhook: se a consulta ao Autentique falha, responde 500 para ele tentar de novo e registra o erro', async () => {
    failQueries = true;
    const r = await hook(evento('signature.viewed', { public_id: 'pub-1', document: { id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f' } }, 'ev-falha'));
    failQueries = false;
    assert.equal(r.status, 500);
    const ev = await db.get("SELECT status, message FROM autentique_events WHERE event_id = 'ev-falha'");
    assert.equal(ev.status, 'error');
    // Como o erro não foi marcado como ok, a nova tentativa do Autentique é processada.
    const retry = await hook(evento('signature.viewed', { public_id: 'pub-1', document: { id: 'f58857da3e925002432f8e57e7b5e896b086fa0d17f7bde2f' } }, 'ev-falha'));
    assert.equal(retry.status, 200);
  });

  it('só o administrador acessa e excluir o contrato apaga os envios', async () => {
    const reg = await call('POST', '/api/auth/login', { body: { email: 'assina@exemplo.com', password: 'senha-forte-1' } });
    assert.equal((await call('GET', `/api/admin/contracts/${contractId}/signatures`, { token: reg.body.token })).status, 403);
    assert.equal((await call('DELETE', `/api/admin/contracts/${contractId}`, { token: admin })).status, 200);
    assert.equal(Number((await db.get('SELECT COUNT(*) AS n FROM contract_signatures')).n), 0);
  });
});
