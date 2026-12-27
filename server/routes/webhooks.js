import crypto from 'crypto';
import express from 'express';
import { config } from '../config.js';
import { handleWebhook as handleConexaWebhook, logProblem } from '../services/conexa.js';
import { handleWebhook as handleAutentiqueWebhook, logProblem as logAutentiqueProblem, verifyWebhookSignature as verifyAutentiqueSignature } from '../services/autentique.js';
import { handleWebhookEvent } from '../services/onlinePayments.js';
import { HttpError, asyncHandler, rateLimit } from '../utils/http.js';

const router = express.Router();

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/**
 * Webhook do Asaas. O Asaas devolve o segredo cadastrado (ASAAS_WEBHOOK_TOKEN) no cabeçalho "asaas-access-token" e o
 * conteúdo do aviso nunca é confiado: o serviço consulta o pagamento na API do Asaas antes de dar baixa.
 * Responde 200 para tudo que foi entendido (inclusive eventos que ignoramos) e 5xx quando vale o Asaas reenviar
 * (depois de 15 falhas seguidas ele pausa a fila de avisos).
 */
router.post(
  '/asaas',
  rateLimit({ windowMs: 60 * 1000, max: 300, key: (req) => req.ip }),
  asyncHandler(async (req, res) => {
    const expected = config.asaas.webhookToken;
    if (!expected || !safeEqual(req.get('asaas-access-token') ?? '', expected)) throw new HttpError(401, 'Não autorizado.');
    res.json({ ok: true, ...(await handleWebhookEvent(req.body)) });
  }),
);

/**
 * Webhook da Conexa (reserva cadastrada, editada, cancelada e recorrente). A Conexa não assina o aviso: o segredo vai na URL
 * (CONEXA_WEBHOOK_TOKEN). Responde 200 mesmo quando o aviso não pôde ser gravado (fica registrado para reprocessar), porque
 * a Conexa bloqueia o webhook depois de 5 falhas seguidas.
 */
router.post(
  '/conexa/:token',
  rateLimit({ windowMs: 60 * 1000, max: 600, key: (req) => req.ip }),
  asyncHandler(async (req, res) => {
    const expected = config.conexa.webhookToken;
    if (!expected || !safeEqual(req.params.token, expected)) {
      await logProblem({
        kind: 'webhook_token',
        message: expected ? `Aviso recusado: o token da URL não confere com CONEXA_WEBHOOK_TOKEN (origem ${req.ip}).` : 'Aviso recusado: CONEXA_WEBHOOK_TOKEN não está definido no servidor.',
        throttleMs: 60 * 1000,
      });
      throw new HttpError(404, 'Não encontrado.');
    }
    try {
      res.json({ ok: true, ...(await handleConexaWebhook(req.body)) });
    } catch (err) {
      console.error('[conexa] falha ao tratar o webhook', err);
      await logProblem({
        kind: 'webhook_erro',
        message: `Falha inesperada ao tratar o aviso: ${err instanceof Error ? err.message : String(err)}`.slice(0, 380),
        payload: req.body ?? null,
      });
      res.json({ ok: false });
    }
  }),
);

/**
 * Webhook do Autentique (visualizou, assinou, recusou). O segredo vai na URL (AUTENTIQUE_WEBHOOK_TOKEN) e, se
 * AUTENTIQUE_WEBHOOK_SECRET existir, o cabeçalho X-Autentique-Signature (HMAC do corpo bruto) também é conferido.
 * O conteúdo do aviso só aponta o documento; o estado vem de uma consulta à API. Se essa consulta falhar, responde 500
 * para o Autentique tentar de novo (ele repete até 3 vezes).
 */
router.post(
  '/autentique/:token',
  rateLimit({ windowMs: 60 * 1000, max: 300, key: (req) => req.ip }),
  asyncHandler(async (req, res) => {
    const expected = config.autentique.webhookToken;
    if (!expected || !safeEqual(req.params.token, expected)) {
      await logAutentiqueProblem({
        kind: 'webhook_token',
        message: expected ? `Aviso recusado: o token da URL não confere com AUTENTIQUE_WEBHOOK_TOKEN (origem ${req.ip}).` : 'Aviso recusado: AUTENTIQUE_WEBHOOK_TOKEN não está definido no servidor.',
        throttleMs: 60 * 1000,
      });
      throw new HttpError(404, 'Não encontrado.');
    }
    if (!verifyAutentiqueSignature(req.rawBody, req.get('x-autentique-signature'))) {
      await logAutentiqueProblem({ kind: 'webhook_assinatura', message: `Aviso recusado: a assinatura HMAC não confere (origem ${req.ip}).`, throttleMs: 60 * 1000 });
      throw new HttpError(401, 'Assinatura inválida.');
    }
    try {
      res.json({ ok: true, ...(await handleAutentiqueWebhook(req.body)) });
    } catch (err) {
      console.error('[autentique] falha ao tratar o webhook', err instanceof Error ? err.message : err);
      res.status(500).json({ ok: false });
    }
  }),
);

export default router;
