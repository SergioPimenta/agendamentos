# Agendamento — harmonizeoser

Sistema de reserva de salas do coworking, separado do site institucional e com a mesma identidade visual
(verde‑sálvia, Fraunces/Manrope, o "dossel" de círculos). Substitui o fluxo que hoje roda na Conexa.

- **Front-end:** React 18 + Vite + Tailwind 4 + React Router (pasta `src/`)
- **Back-end:** Node 22.5+ / Express (pasta `server/`)
- **Banco:** SQLite (zero configuração, ótimo p/ dev e instalações simples) **ou** MySQL/MariaDB (produção). Basta preencher `DB_HOST` no `.env`.

## Rodando localmente

```bash
npm install
npm --prefix server install
cp server/.env.example server/.env     # ajuste se quiser (ADMIN_PASSWORD, SEED_DEMO=true …)

npm run dev:api      # API em http://localhost:3001
npm run dev          # Front em http://localhost:5173 (proxy para /api)
```

No primeiro start o sistema cria as tabelas, as 6 salas, os planos, o horário de funcionamento e o usuário administrador
(`ADMIN_EMAIL` / `ADMIN_PASSWORD` do `.env`; em dev, sem senha definida, veja `server/db/migrate.js`).
Com `SEED_DEMO=true` também cria clientes e reservas de exemplo.

Testes da API (regras de conflito, preço/plano, cancelamento, bloqueios, concorrência):

```bash
npm test
```

## Produção

```bash
npm run build                      # gera dist/
NODE_ENV=production npm start      # um único processo serve API + front
```

Variáveis obrigatórias em produção: `JWT_SECRET` (≥ 24 caracteres), `APP_URL`, `ADMIN_PASSWORD` e, para MySQL,
`DB_HOST / DB_USER / DB_PASSWORD / DB_NAME`. Atrás de Nginx/proxy use `TRUST_PROXY=1`. Veja `server/.env.example`.
Faça backup do banco (`server/data/agendamento.db` no SQLite) e da pasta `server/uploads/` (fotos das salas).

## O que o sistema faz

**Cliente** (`/app`)
- Cadastro, login e "esqueci minha senha" (link por e-mail)
- **Reservar sala:** calendário do mês com dias lotados/livres, grade de horários por sala em tempo real, duração
  rápida, reservas recorrentes semanais, valor calculado na hora (já descontando as horas do plano)
- Minhas reservas (próximas/histórico), alterar, cancelar (respeitando o prazo), adicionar ao calendário (.ics)
- Consumo e faturas por mês, saldo de horas do plano
- Catálogo de salas, perfil, ajuda/FAQ e contato

**Administração** (`/admin`)
- Painel: reservas de hoje, pendências, receita, a receber, ocupação dos últimos/próximos dias, salas mais usadas
- **Agenda** visual (dia por sala / semana por sala): clique num horário vazio para reservar, clique numa reserva para gerenciar
- Reservas: busca e filtros, aprovar, não compareceu, reativar, marcar pagamento, exportar CSV
- Clientes (plano, contato, histórico, fatura do mês, "marcar mês como pago"), Salas (fotos, preço/h, capacidade,
  duração mín./máx., intervalo entre reservas), Planos (horas incluídas, ilimitado, desconto em horas extras)
- Bloqueios (feriados, manutenção) por sala ou geral
- Relatórios (ocupação, receita, por dia da semana, por horário, por sala, por cliente)
- Configurações: horário de funcionamento por dia, intervalo da agenda, antecedência mínima/máxima, prazo de
  cancelamento, limite de reservas futuras, aprovação manual, cadastro aberto/fechado, aviso na tela de reservas

## Pagamentos online (Asaas)

O cliente paga a fatura (ou uma reserva) com Pix, cartão ou boleto na fatura hospedada do Asaas (nenhum dado de cartão passa pelo
nosso servidor). Quando o pagamento é confirmado, a baixa é automática e entra no Financeiro.

1. No Asaas, gere a **chave de API** (Integrações → Chaves de API). Para testar, crie antes uma conta no sandbox (https://sandbox.asaas.com),
   que é separada da conta real e tem chave própria.
2. Em `server/.env` (ou nas variáveis da hospedagem): `ASAAS_API_KEY=...` e `ASAAS_WEBHOOK_TOKEN=` (texto longo e aleatório, 32 a 255
   caracteres, diferente da chave). Se a chave tiver `$`, coloque-a entre aspas simples no `.env`. Reinicie o servidor.
3. No Asaas, em Integrações → Webhooks, cadastre `https://agenda.harmonizeoser.com.br/api/webhooks/asaas` com o **mesmo valor** de
   `ASAAS_WEBHOOK_TOKEN` no campo "Token de autenticação" e marque os eventos de cobrança (`PAYMENT_CONFIRMED`, `PAYMENT_RECEIVED`,
   `PAYMENT_OVERDUE`, `PAYMENT_DELETED`, `PAYMENT_REFUNDED`).
4. Em **Configurações → Pagamentos online**: "Testar conexão" e depois ligue "Aceitar pagamento online".
5. Cliente: botão **Pagar** em Consumo e faturas. Administração: **Cobrar online** em Contas a receber (gera link para copiar/WhatsApp) e
   acompanhamento em **Financeiro → Pagamentos online**.

O Asaas exige **CPF ou CNPJ** do cliente para cobrar. Sem ele no cadastro, a cobrança é recusada com um aviso (no popup de reserva o
cliente informa o CPF/CNPJ na hora).

### Pagar a reserva na hora (Pix no popup, cartão pela fatura)

Em **Configurações → Pagamentos online → "Cobrar no ato da reserva"**. Com isso ligado, ao reservar o cliente segue para uma etapa de
pagamento no próprio popup (e no painel da página da sala): o horário fica **guardado por 15 minutos** (configurável), ele paga com
**Pix** (QR code na tela) ou segue para a fatura do Asaas para pagar com **cartão**, e a reserva só é confirmada quando o pagamento cai.
Se não pagar a tempo, ou desistir, o horário é liberado.

**Carrinho:** com o pagamento online ligado, o cliente pode usar "Adicionar ao carrinho" ao reservar (inclusive com repetição semanal). Cada reserva fica guardada (`hold_until`, padrão 30 min em Configurações → "Tempo no carrinho") e a página **Carrinho** (`/app/carrinho`) paga todas de uma vez, por Pix ou pela fatura do Asaas (uma cobrança só, `kind = cart`). Ao pagar, todas confirmam juntas; as que passarem do prazo são liberadas sozinhas. Reserva sem valor a cobrar (coberta por plano ou pacote) não entra no carrinho: confirma direto.

- Não passam por esse fluxo: reservas feitas pela recepção, reservas recorrentes (seguem na fatura mensal) e reservas sem valor a cobrar
  (por exemplo, horas incluídas no plano).

Segurança: o conteúdo do webhook nunca é confiado — antes de dar baixa o sistema consulta o pagamento direto na API do Asaas.
O endereço do webhook leva um segredo e o servidor precisa ser acessível pela internet (HTTPS) para receber as confirmações.

## Regras de negócio (resumo)

- Datas e horas são guardadas no horário de Curitiba (`America/Sao_Paulo`), sem conversão de fuso.
- Conflitos são checados **dentro de uma transação** com trava por sala — duas pessoas não conseguem reservar o mesmo horário.
- Horas do plano são consumidas por mês, na ordem das reservas; cancelar devolve as horas. O excedente é cobrado pelo
  valor/hora da sala com o desconto do plano. A cobrança em si (Pix/boleto) acontece fora do sistema: o admin registra o pagamento.
- Cancelar/alterar (cliente): sem custo até `cancel_min_hours` (24h); entre `cancel_mid_hours` (12h) e esse prazo retém `cancel_mid_fee_pct` (30%); abaixo, `cancel_low_fee_pct` (60%). Reserva paga vira crédito (já descontada a retenção) válido `bank_credit_days` (30) dias a partir da data da reserva, usável em até `credit_max_reschedules` (2) reservas; reserva não paga e alteração geram taxa a receber. A administração cancela sem retenção.

## Estrutura

```
server/
  index.js            app Express (createApp: helmet, CORS, rotas, serve dist/)
  start.js            sobe o servidor e as rotinas em segundo plano (npm start)
  start.cjs           entrada para hospedagens que usam require() (Hostinger): carrega o start.js
  config.js           variáveis de ambiente
  db/                 adaptador SQLite/MySQL, migrações e seed
  services/           disponibilidade, reservas (preço, recorrência, cancelamento), configurações
  routes/             auth, app (cliente), admin
  tests/              testes de integração (node --test)
src/
  components/ui       botões, formulários, modal, toasts, badges…
  components/booking  calendário, grade de horários, formulário de reserva, agenda (TimeGrid)
  pages/auth|app|admin
```

## Deploy na Hostinger (Node.js Web App, em um subdomínio)

Funciona em planos com *Node.js Web Apps* (Business ou Cloud). Um único processo serve a API e o front-end, no subdomínio que você escolher
(ex.: `agenda.harmonizeoser.com.br`), enquanto o site institucional continua no domínio principal.

1. **Subdomínio:** hPanel → *Domínios* → *Subdomínios* → crie `agenda` (ou o nome que preferir). O SSL é emitido sozinho.
2. **Banco de dados (escolha um):**
   - **Manter o Postgres atual (Neon):** use a mesma `DATABASE_URL` da Vercel. Os dados continuam todos lá.
   - **MySQL da Hostinger:** hPanel → *Bancos de dados* → crie o banco e o usuário; use `DB_HOST` (normalmente `localhost`), `DB_USER`, `DB_PASSWORD`, `DB_NAME`.
   - **Não use SQLite** na Hostinger: a pasta do app é recriada a cada deploy e o arquivo do banco se perderia.
3. **Criar o app:** hPanel → *Sites* → *Adicionar site* → *Node.js web app* → *Importar repositório Git* → conecte o GitHub e escolha este repositório (branch `main`).
4. **Configurações do deploy:**
   - Framework: **Other** · Node.js: **22** (ou 24)
   - Comando de build: `build`
   - Arquivo de entrada (*Entry file*): `server/start.cjs` (a Hostinger carrega o arquivo com `require()`, que não aceita o `start.js` por ele ser ESM com `await` no topo; o `.cjs` apenas o carrega por `import()`)
   - Deixe o diretório de saída vazio.
   - O `npm install` da raiz já instala também as dependências de `server/` (script `postinstall`).
5. **Variáveis de ambiente** (na mesma tela): `NODE_ENV=production`, `JWT_SECRET` (24+ caracteres), `APP_URL` (ex.: `https://agenda.harmonizeoser.com.br`),
   `TRUST_PROXY=1`, o banco escolhido (`DATABASE_URL` **ou** `DB_*`), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `CRON_SECRET`, `UPLOADS_DIR`
   (pasta fora do código para as fotos das salas, ex.: `/home/SEU_USUARIO/uploads-agendamentos`; crie-a antes), e-mail (`EMAIL_HOST=smtp.hostinger.com`,
   `EMAIL_PORT=465`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`, `NOTIFY_EMAIL`) e, para pagamentos, `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN`.
6. **Domínio:** ao criar o app, escolha o subdomínio criado no passo 1 como endereço do site.
7. **Rotina automática (recomendado):** hPanel → *Avançado* → *Cron Jobs*, a cada 5 minutos:
   `curl -fsS -H "Authorization: Bearer SEU_CRON_SECRET" https://agenda.harmonizeoser.com.br/api/cron/sweep`
   (libera horários não pagos, encerra sessões esquecidas, envia e-mails de aniversário e mantém o app acordado).
8. **Asaas:** cadastre o webhook `https://agenda.harmonizeoser.com.br/api/webhooks/asaas` com o mesmo valor de `ASAAS_WEBHOOK_TOKEN`.

Cada `git push` na `main` redeploya sozinho (variáveis e `UPLOADS_DIR` permanecem). Faça backup do banco e da pasta de uploads.

## Deploy na Vercel

O front-end vira estático e a API roda como uma função (`api/index.js`, configurada em `vercel.json`).

1. **Banco externo é obrigatório.** O SQLite grava em arquivo e a Vercel não guarda arquivos entre execuções. O sistema aceita Postgres (`DATABASE_URL`, ex.: Neon, que a Vercel cria em *Storage*) ou MySQL (`DB_HOST`, `DB_USER`...). As tabelas são criadas sozinhas no primeiro acesso.
2. Importe o repositório em vercel.com/new (ou rode `npx vercel` na pasta do projeto).
3. Em *Settings → Environment Variables* defina: `JWT_SECRET` (24+ caracteres), `APP_URL` (a URL final, ex.: `https://seu-projeto.vercel.app`), `TRUST_PROXY=1`, `DATABASE_URL` (ou `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` para MySQL), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_USER`, `EMAIL_PASS`, `EMAIL_FROM`, `CRON_SECRET` (qualquer texto longo) e, para pagamentos, `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN`.
4. No Asaas, aponte o webhook para `https://seu-projeto.vercel.app/api/webhooks/asaas` (token = `ASAAS_WEBHOOK_TOKEN`).

Limitações na Vercel:
- **Fotos enviadas pelo painel** (upload de imagem das salas) vão para uma pasta temporária e **somem**. Para uso real, falta ligar um armazenamento (Vercel Blob/S3).
- A rotina que libera horários não pagos e encerra sessões esquecidas roda por Vercel Cron em `/api/cron/sweep`. No plano Hobby só é permitido 1 execução por dia; no Pro troque o `schedule` do `vercel.json` para `*/5 * * * *`. Mesmo assim, reservas vencidas sem pagamento são liberadas sempre que alguém consulta a disponibilidade.
