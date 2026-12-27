import dotenv from 'dotenv';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isProd = process.env.NODE_ENV === 'production';

if (isProd && (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 24)) {
  throw new Error('JWT_SECRET precisa estar definido (mín. 24 caracteres) em produção.');
}

export const config = {
  isProd,
  port: Number(process.env.PORT) || 3001,
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  appUrl: (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, ''),
  // 'postgres' quando DATABASE_URL está definido (Neon, Supabase...), 'mysql' quando DB_HOST está definido;
  // caso contrário SQLite local (arquivo).
  databaseUrl: process.env.DATABASE_URL || '',
  dbDriver: process.env.DATABASE_URL ? 'postgres' : process.env.DB_HOST ? 'mysql' : 'sqlite',
  sqlitePath: process.env.SQLITE_PATH || path.join(__dirname, 'data', 'agendamento.db'),
  mysql: {
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  },
  admin: {
    name: process.env.ADMIN_NAME || 'Administração',
    email: (process.env.ADMIN_EMAIL || 'admin@harmonizeoser.com.br').toLowerCase(),
    password: process.env.ADMIN_PASSWORD || '',
  },
  seedDemo: process.env.SEED_DEMO === 'true',
  mail: {
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT) || 587,
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
    from: process.env.EMAIL_FROM || process.env.EMAIL_USER,
    notify: process.env.NOTIFY_EMAIL || '',
  },
  // Asaas (pagamentos online). A chave de acesso fica só aqui, nunca no banco nem no front-end.
  asaas: {
    apiKey: process.env.ASAAS_API_KEY || '',
    // "sandbox" (testes, conta separada) ou "production". Sem ASAAS_ENV, chave de testes ($aact_hmlg_...) usa o sandbox e as demais, produção.
    env: (process.env.ASAAS_ENV || '').toLowerCase(),
    apiUrl: (process.env.ASAAS_API_URL || '').replace(/\/$/, ''),
    // Segredo que o Asaas devolve no cabeçalho "asaas-access-token" de cada aviso (32 a 255 caracteres).
    webhookToken: process.env.ASAAS_WEBHOOK_TOKEN || '',
  },
  // Conexa (sistema anterior): recebe os avisos de reserva (webhook) e, com o token, lê a API para conferir. Tudo só no servidor.
  conexa: {
    // Subdomínio ("minhaempresa") ou a URL completa da API v2.
    url: process.env.CONEXA_URL || '',
    token: process.env.CONEXA_TOKEN || '',
    webhookToken: process.env.CONEXA_WEBHOOK_TOKEN || '',
    minIntervalMs: Number(process.env.CONEXA_MIN_INTERVAL_MS ?? 1100), // limite oficial: 60 chamadas por minuto
    syncMinutes: Number(process.env.CONEXA_SYNC_MINUTES) || 60,
    // Reserva de um cliente que ainda não existe aqui: cria o cadastro com o nome e o e-mail que a Conexa mandou.
    // CONEXA_AUTO_CREATE_CLIENTS=false faz o aviso ficar parado até o cliente ser cadastrado à mão.
    autoCreateClients: String(process.env.CONEXA_AUTO_CREATE_CLIENTS ?? 'true').toLowerCase() !== 'false',
  },
  // Autentique (assinatura eletrônica dos contratos). Tudo só no servidor.
  autentique: {
    token: process.env.AUTENTIQUE_TOKEN || '',
    apiUrl: (process.env.AUTENTIQUE_API_URL || 'https://api.autentique.com.br/v2/graphql').replace(/\/$/, ''),
    // Sandbox: não gasta crédito e o documento não tem validade. Fica LIGADO até AUTENTIQUE_SANDBOX=false.
    sandbox: String(process.env.AUTENTIQUE_SANDBOX ?? 'true').toLowerCase() !== 'false',
    // Segredo que vai na URL do webhook (qualquer texto longo e aleatório).
    webhookToken: process.env.AUTENTIQUE_WEBHOOK_TOKEN || '',
    // Opcional: segredo HMAC do webhook (cabeçalho X-Autentique-Signature), se o painel do Autentique fornecer um.
    webhookSecret: process.env.AUTENTIQUE_WEBHOOK_SECRET || '',
    minIntervalMs: Number(process.env.AUTENTIQUE_MIN_INTERVAL_MS ?? 1100), // limite oficial: 60 chamadas por minuto
  },
  // Segredo do Vercel Cron (header Authorization: Bearer ...) para a rotina de limpeza em /api/cron/sweep.
  cronSecret: process.env.CRON_SECRET || '',
  // Na Vercel o disco do projeto é somente leitura; /tmp aceita escrita, mas some entre execuções.
  // UPLOADS_DIR aponta para uma pasta fora do código (ex.: na Hostinger, para as fotos sobreviverem a cada novo deploy).
  uploadsDir: process.env.UPLOADS_DIR || (process.env.VERCEL ? path.join(os.tmpdir(), 'uploads') : path.join(__dirname, 'uploads')),
  distDir: path.join(__dirname, '..', 'dist'),
};
