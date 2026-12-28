import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { config } from '../config.js';
import { db } from './index.js';
import { nowStamp, addDays, nowLocal, weekdayOf, toMin } from '../utils/time.js';
import { DEFAULT_PROFILES } from '../services/access.js';

const PK = { mysql: 'INT AUTO_INCREMENT PRIMARY KEY', postgres: 'SERIAL PRIMARY KEY', sqlite: 'INTEGER PRIMARY KEY AUTOINCREMENT' };
const pk = () => PK[db.dialect];
const tail = () => (db.dialect === 'mysql' ? ' ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci' : '');

/** Datas e horas são guardadas como texto no horário local de Curitiba (YYYY-MM-DD / HH:MM). */
const migrations = [
  {
    id: '001_initial',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS plans (
        id ${pk()},
        name VARCHAR(80) NOT NULL,
        description VARCHAR(255) NOT NULL DEFAULT '',
        included_minutes INT NOT NULL DEFAULT 0,
        unlimited INT NOT NULL DEFAULT 0,
        room_discount_percent INT NOT NULL DEFAULT 0,
        price_cents INT NOT NULL DEFAULT 0,
        active INT NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS users (
        id ${pk()},
        name VARCHAR(120) NOT NULL,
        email VARCHAR(160) NOT NULL UNIQUE,
        password VARCHAR(255) NOT NULL,
        role VARCHAR(20) NOT NULL DEFAULT 'client',
        phone VARCHAR(30) NOT NULL DEFAULT '',
        document VARCHAR(20) NOT NULL DEFAULT '',
        company VARCHAR(120) NOT NULL DEFAULT '',
        plan_id INT NULL,
        notes TEXT NULL,
        active INT NOT NULL DEFAULT 1,
        reset_token_hash VARCHAR(64) NULL,
        reset_expires VARCHAR(19) NULL,
        last_login_at VARCHAR(19) NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS rooms (
        id ${pk()},
        name VARCHAR(80) NOT NULL,
        slug VARCHAR(80) NOT NULL UNIQUE,
        tagline VARCHAR(160) NOT NULL DEFAULT '',
        description TEXT NULL,
        capacity INT NOT NULL DEFAULT 2,
        price_cents INT NOT NULL DEFAULT 0,
        image VARCHAR(255) NOT NULL DEFAULT '',
        amenities TEXT NULL,
        min_minutes INT NOT NULL DEFAULT 60,
        max_minutes INT NOT NULL DEFAULT 480,
        buffer_minutes INT NOT NULL DEFAULT 60,
        active INT NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS business_hours (
        weekday INT NOT NULL PRIMARY KEY,
        is_open INT NOT NULL DEFAULT 1,
        open_time VARCHAR(5) NOT NULL DEFAULT '08:00',
        close_time VARCHAR(5) NOT NULL DEFAULT '20:00'
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS blocks (
        id ${pk()},
        room_id INT NULL,
        start_at VARCHAR(16) NOT NULL,
        end_at VARCHAR(16) NOT NULL,
        reason VARCHAR(200) NOT NULL DEFAULT '',
        created_by INT NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS bookings (
        id ${pk()},
        code VARCHAR(12) NOT NULL UNIQUE,
        room_id INT NOT NULL,
        user_id INT NOT NULL,
        date VARCHAR(10) NOT NULL,
        start_time VARCHAR(5) NOT NULL,
        end_time VARCHAR(5) NOT NULL,
        start_at VARCHAR(16) NOT NULL,
        end_at VARCHAR(16) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
        title VARCHAR(160) NOT NULL DEFAULT '',
        notes TEXT NULL,
        attendees INT NOT NULL DEFAULT 1,
        total_minutes INT NOT NULL,
        included_minutes INT NOT NULL DEFAULT 0,
        price_cents INT NOT NULL DEFAULT 0,
        payment_status VARCHAR(12) NOT NULL DEFAULT 'none',
        series_id VARCHAR(20) NULL,
        created_by INT NULL,
        cancelled_at VARCHAR(19) NULL,
        cancelled_by INT NULL,
        cancel_reason VARCHAR(255) NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS settings (
        k VARCHAR(60) NOT NULL PRIMARY KEY,
        v TEXT NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_bookings_room_start ON bookings (room_id, start_at)`,
      `CREATE INDEX idx_bookings_user_date ON bookings (user_id, date)`,
      `CREATE INDEX idx_bookings_date ON bookings (date)`,
      `CREATE INDEX idx_blocks_start ON blocks (start_at)`,
    ],
  },
  {
    // Só guarda o que a administração personalizou; o texto padrão vive em services/emailTemplates.js.
    id: '002_email_templates',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS email_templates (
        template_key VARCHAR(60) NOT NULL PRIMARY KEY,
        subject VARCHAR(200) NOT NULL,
        title VARCHAR(160) NOT NULL,
        body TEXT NOT NULL,
        cta_label VARCHAR(60) NOT NULL DEFAULT '',
        enabled INT NOT NULL DEFAULT 1,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
    ],
  },
  {
    // Check-in / check-out da sala e cobrança de excedente (por minuto).
    id: '003_sessions',
    statements: () => [
      `ALTER TABLE bookings ADD COLUMN checked_in_at VARCHAR(19) NULL`,
      `ALTER TABLE bookings ADD COLUMN check_in_method VARCHAR(10) NULL`,
      `ALTER TABLE bookings ADD COLUMN checked_out_at VARCHAR(19) NULL`,
      `ALTER TABLE bookings ADD COLUMN check_out_method VARCHAR(10) NULL`,
      `ALTER TABLE bookings ADD COLUMN overtime_minutes INT NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN overtime_cents INT NOT NULL DEFAULT 0`,
      `ALTER TABLE bookings ADD COLUMN overtime_payment_status VARCHAR(12) NOT NULL DEFAULT 'none'`,
    ],
  },
  {
    // Financeiro: data/forma de pagamento nas reservas, contas a pagar e lançamentos avulsos a receber.
    id: '004_finance',
    statements: () => [
      `ALTER TABLE bookings ADD COLUMN paid_at VARCHAR(19) NULL`,
      `ALTER TABLE bookings ADD COLUMN payment_method VARCHAR(20) NULL`,
      `ALTER TABLE bookings ADD COLUMN overtime_paid_at VARCHAR(19) NULL`,
      `ALTER TABLE bookings ADD COLUMN overtime_payment_method VARCHAR(20) NULL`,
      `UPDATE bookings SET paid_at = updated_at WHERE payment_status = 'paid' AND paid_at IS NULL`,
      `UPDATE bookings SET overtime_paid_at = updated_at WHERE overtime_payment_status = 'paid' AND overtime_paid_at IS NULL`,
      `CREATE TABLE IF NOT EXISTS payables (
        id ${pk()},
        description VARCHAR(160) NOT NULL,
        supplier VARCHAR(120) NOT NULL DEFAULT '',
        category VARCHAR(40) NOT NULL DEFAULT 'Outros',
        amount_cents INT NOT NULL,
        due_date VARCHAR(10) NOT NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        paid_at VARCHAR(19) NULL,
        payment_method VARCHAR(20) NULL,
        notes TEXT NULL,
        series_id VARCHAR(20) NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS receivables (
        id ${pk()},
        user_id INT NULL,
        description VARCHAR(160) NOT NULL,
        category VARCHAR(40) NOT NULL DEFAULT 'Outros',
        amount_cents INT NOT NULL,
        due_date VARCHAR(10) NOT NULL,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        paid_at VARCHAR(19) NULL,
        payment_method VARCHAR(20) NULL,
        notes TEXT NULL,
        ref VARCHAR(60) NULL UNIQUE,
        series_id VARCHAR(20) NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_payables_due ON payables (due_date)`,
      `CREATE INDEX idx_receivables_due ON receivables (due_date)`,
    ],
  },
  {
    // Pagamentos online (Asaas; antes Pagar.me): uma linha por cobrança gerada; `items` guarda o que ela quita.
    id: '005_online_payments',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS online_payments (
        id ${pk()},
        user_id INT NOT NULL,
        provider VARCHAR(20) NOT NULL DEFAULT 'pagarme',
        kind VARCHAR(12) NOT NULL,
        description VARCHAR(160) NOT NULL DEFAULT '',
        items TEXT NOT NULL,
        amount_cents INT NOT NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pending',
        provider_order_id VARCHAR(60) NULL UNIQUE,
        provider_charge_id VARCHAR(60) NULL,
        checkout_url VARCHAR(400) NULL,
        method VARCHAR(20) NULL,
        paid_at VARCHAR(19) NULL,
        expires_at VARCHAR(19) NULL,
        needs_review INT NOT NULL DEFAULT 0,
        note VARCHAR(255) NULL,
        last_event VARCHAR(40) NULL,
        created_by INT NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_online_payments_user ON online_payments (user_id)`,
      `CREATE INDEX idx_online_payments_status ON online_payments (status)`,
    ],
  },
  {
    // Pagamento no ato da reserva: o horário fica "segurado" (hold_until) enquanto o cliente paga no popup.
    id: '006_pay_on_booking',
    statements: () => [
      `ALTER TABLE bookings ADD COLUMN hold_until VARCHAR(19) NULL`,
      `ALTER TABLE online_payments ADD COLUMN pix_qr_code TEXT NULL`,
    ],
  },
  {
    // Convidados da reserva (e-mails), avisados quando a reserva é confirmada, alterada ou cancelada.
    id: '007_booking_guests',
    statements: () => [`ALTER TABLE bookings ADD COLUMN guests TEXT NULL`],
  },
  {
    // Perfis de acesso ao painel administrativo (nível por módulo) e o perfil de cada usuário.
    id: '008_access_profiles',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS access_profiles (
        id ${pk()},
        name VARCHAR(60) NOT NULL UNIQUE,
        description VARCHAR(200) NOT NULL DEFAULT '',
        permissions TEXT NOT NULL,
        is_system INT NOT NULL DEFAULT 0,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `ALTER TABLE users ADD COLUMN profile_id INT NULL`,
    ],
  },
  {
    // Aniversariantes: data de nascimento (YYYY-MM-DD) e o último ano em que o e-mail de parabéns foi enviado.
    id: '009_birthdays',
    statements: () => [
      `ALTER TABLE users ADD COLUMN birth_date VARCHAR(10) NULL`,
      `ALTER TABLE users ADD COLUMN birthday_sent_year INT NULL`,
    ],
  },
  {
    // Troca de plano pelo cliente: a mensalidade gerada guarda o plano que ela ativa quando for paga.
    id: '010_plan_change',
    statements: () => [`ALTER TABLE receivables ADD COLUMN plan_id INT NULL`],
  },
  {
    // Vitrine do plano, editável pelo painel: ícone, textos, lista de benefícios e tabela de descontos.
    id: '011_plan_showcase',
    statements: () => [
      `ALTER TABLE plans ADD COLUMN subtitle VARCHAR(120) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN icon VARCHAR(20) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN price_label VARCHAR(80) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN price_note VARCHAR(120) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN featured INT NOT NULL DEFAULT 0`,
      `ALTER TABLE plans ADD COLUMN features TEXT NULL`,
      `ALTER TABLE plans ADD COLUMN tiers TEXT NULL`,
      `ALTER TABLE plans ADD COLUMN tiers_note VARCHAR(255) NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Plano em faixa larga (ex.: Endereço Comercial) e contratação por WhatsApp em vez de pagamento online.
    id: '012_plan_banner',
    statements: () => [
      `ALTER TABLE plans ADD COLUMN layout VARCHAR(10) NOT NULL DEFAULT 'card'`,
      `ALTER TABLE plans ADD COLUMN headline VARCHAR(160) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN cta_label VARCHAR(80) NOT NULL DEFAULT ''`,
      `ALTER TABLE plans ADD COLUMN contact_only INT NOT NULL DEFAULT 0`,
    ],
  },
  {
    // Pacotes de horas: catálogo (configurado pela administração), compras do cliente e o consumo de cada compra nas reservas.
    id: '013_hour_packages',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS hour_packages (
        id ${pk()},
        name VARCHAR(80) NOT NULL,
        subtitle VARCHAR(120) NOT NULL DEFAULT '',
        description VARCHAR(255) NOT NULL DEFAULT '',
        minutes INT NOT NULL,
        price_cents INT NOT NULL DEFAULT 0,
        validity_days INT NOT NULL DEFAULT 0,
        icon VARCHAR(20) NOT NULL DEFAULT '',
        featured INT NOT NULL DEFAULT 0,
        features TEXT NULL,
        active INT NOT NULL DEFAULT 1,
        sort_order INT NOT NULL DEFAULT 0,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS package_purchases (
        id ${pk()},
        user_id INT NOT NULL,
        package_id INT NULL,
        name VARCHAR(80) NOT NULL,
        minutes_total INT NOT NULL,
        price_cents INT NOT NULL DEFAULT 0,
        validity_days INT NOT NULL DEFAULT 0,
        status VARCHAR(10) NOT NULL DEFAULT 'pending',
        receivable_id INT NULL,
        paid_at VARCHAR(19) NULL,
        expires_at VARCHAR(10) NULL,
        created_by INT NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS package_usage (
        id ${pk()},
        purchase_id INT NOT NULL,
        booking_id INT NOT NULL,
        minutes INT NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_package_purchases_user ON package_purchases (user_id)`,
      `CREATE INDEX idx_package_usage_booking ON package_usage (booking_id)`,
      `CREATE INDEX idx_package_usage_purchase ON package_usage (purchase_id)`,
      `ALTER TABLE bookings ADD COLUMN package_minutes INT NOT NULL DEFAULT 0`,
      `ALTER TABLE receivables ADD COLUMN package_purchase_id INT NULL`,
    ],
  },
  {
    // Banco de horas: cada compra de pacote é um "lote"; reservas pagas e canceladas e ajustes da recepção também viram lotes.
    id: '014_hour_bank',
    statements: () => [
      `ALTER TABLE package_purchases ADD COLUMN source VARCHAR(20) NOT NULL DEFAULT 'package'`,
      `ALTER TABLE package_purchases ADD COLUMN booking_id INT NULL`,
      `ALTER TABLE package_purchases ADD COLUMN note VARCHAR(255) NOT NULL DEFAULT ''`,
    ],
  },
  {
    // Salas em que as horas de um pacote valem (lista de ids em JSON; vazio/nulo = todas). A compra guarda uma cópia.
    id: '015_package_rooms',
    statements: () => [
      `ALTER TABLE hour_packages ADD COLUMN room_ids TEXT NULL`,
      `ALTER TABLE package_purchases ADD COLUMN room_ids TEXT NULL`,
    ],
  },
  {
    // Dados dos clientes trazidos de outros sistemas: código de origem, cidade/UF, etiquetas e início do plano.
    id: '016_client_import_fields',
    statements: () => [
      `ALTER TABLE users ADD COLUMN legacy_code VARCHAR(20) NULL`,
      `ALTER TABLE users ADD COLUMN city VARCHAR(80) NOT NULL DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN state VARCHAR(2) NOT NULL DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN tags VARCHAR(255) NOT NULL DEFAULT ''`,
      `ALTER TABLE users ADD COLUMN plan_since VARCHAR(10) NULL`,
      `CREATE INDEX idx_users_legacy_code ON users (legacy_code)`,
    ],
  },
  {
    // Pessoas de cada cliente (titular, sócios, responsáveis): contato, documentos e se assina o contrato ou é fiador.
    id: '017_client_people',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS client_people (
        id ${pk()},
        user_id INT NOT NULL,
        name VARCHAR(120) NOT NULL,
        gender VARCHAR(12) NOT NULL DEFAULT '',
        birth_date VARCHAR(10) NULL,
        email VARCHAR(160) NOT NULL DEFAULT '',
        phone VARCHAR(30) NOT NULL DEFAULT '',
        phone2 VARCHAR(30) NOT NULL DEFAULT '',
        role VARCHAR(80) NOT NULL DEFAULT '',
        rg VARCHAR(20) NOT NULL DEFAULT '',
        cpf VARCHAR(14) NOT NULL DEFAULT '',
        signs_contract INT NOT NULL DEFAULT 0,
        guarantor INT NOT NULL DEFAULT 0,
        active INT NOT NULL DEFAULT 1,
        is_primary INT NOT NULL DEFAULT 0,
        legacy_id VARCHAR(20) NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_client_people_user ON client_people (user_id)`,
    ],
  },
  {
    // Clientes cadastrados antes das pessoas (ou sem nenhuma) ganham a pessoa principal, com os dados do próprio cadastro.
    id: '018_client_people_backfill',
    statements: () => [
      `INSERT INTO client_people (user_id, name, birth_date, email, phone, cpf, signs_contract, active, is_primary, created_at)
       SELECT u.id, u.name, u.birth_date,
              CASE WHEN u.email LIKE '%@sem-email.invalid' THEN '' ELSE u.email END,
              u.phone,
              CASE WHEN LENGTH(u.document) = 11 THEN u.document ELSE '' END,
              1, 1, 1, u.created_at
         FROM users u
        WHERE u.role = 'client' AND NOT EXISTS (SELECT 1 FROM client_people p WHERE p.user_id = u.id)`,
    ],
  },
  {
    // Convidados de reservas (o relatório do sistema anterior e, daqui em diante, todo convidado de uma reserva nova).
    id: '019_client_guests',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS client_guests (
        id ${pk()},
        user_id INT NULL,
        client_code VARCHAR(20) NULL,
        client_name VARCHAR(120) NOT NULL DEFAULT '',
        host_name VARCHAR(120) NOT NULL DEFAULT '',
        name VARCHAR(120) NOT NULL DEFAULT '',
        email VARCHAR(160) NOT NULL,
        unit VARCHAR(80) NOT NULL DEFAULT '',
        invite_date VARCHAR(10) NULL,
        invite_start VARCHAR(5) NOT NULL DEFAULT '',
        invite_end VARCHAR(5) NOT NULL DEFAULT '',
        linked INT NOT NULL DEFAULT 1,
        booking_id INT NULL,
        legacy_id VARCHAR(20) NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_client_guests_user ON client_guests (user_id)`,
      `CREATE INDEX idx_client_guests_booking ON client_guests (booking_id)`,
      `CREATE INDEX idx_client_guests_email ON client_guests (email)`,
    ],
  },
  {
    // Reservas trazidas do sistema anterior guardam o número de lá (evita importar duas vezes).
    id: '020_booking_legacy_id',
    statements: () => [
      `ALTER TABLE bookings ADD COLUMN legacy_id VARCHAR(20) NULL`,
      `CREATE INDEX idx_bookings_legacy ON bookings (legacy_id)`,
    ],
  },
  {
    // Salas do sistema anterior que ainda não existiam aqui (textos de exemplo para completar no painel).
    // Só cria a que não existe (pelo apelido ou pelo nome), então é seguro onde a sala já foi cadastrada.
    id: '021_legacy_rooms',
    statements: () => [
      async (tx) => {
        // Instalação nova (sem salas) segue o catálogo padrão; isto vale só para quem já tem salas cadastradas.
        if (!Number((await tx.get('SELECT COUNT(*) AS n FROM rooms')).n)) return;
        const lorem = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.';
        const rooms = [
          { name: 'Sala Estrela', slug: 'estrela', names: ['sala estrela', 'estrela'], capacity: 10, price_cents: 3400 },
          { name: 'Sala Mar', slug: 'mar', names: ['sala mar', 'mar'], capacity: 4, price_cents: 3400 },
          { name: 'Oceano - Salão de Festas', slug: 'oceano', names: ['oceano', 'sala oceano', 'oceano - salão de festas'], capacity: 40, price_cents: 13500 },
          { name: 'Lua - Sl. Eventos', slug: 'lua', names: ['lua', 'sala lua', 'lua - sl. eventos', 'lua - sala de eventos'], capacity: 30, price_cents: 10000 },
        ];
        let order = Number((await tx.get('SELECT COALESCE(MAX(sort_order), -1) AS n FROM rooms')).n);
        for (const r of rooms) {
          const exists = await tx.get(
            `SELECT id FROM rooms WHERE slug = ? OR LOWER(name) IN (${r.names.map(() => '?').join(', ')})`,
            [r.slug, ...r.names],
          );
          if (exists) continue;
          order += 1;
          await tx.run(
            `INSERT INTO rooms (name, slug, tagline, description, capacity, price_cents, image, amenities, min_minutes, max_minutes, buffer_minutes, active, sort_order, created_at)
             VALUES (?, ?, ?, ?, ?, ?, '', ?, 60, 480, 60, 1, ?, ?)`,
            [r.name, r.slug, 'Lorem ipsum dolor sit amet', lorem, r.capacity, r.price_cents, JSON.stringify(['Lorem ipsum', 'Dolor sit amet', 'Consectetur adipiscing']), order, nowStamp()],
          );
        }
      },
    ],
  },
  {
    // A Sala Estrela (sistema modular) é usada o dia todo: aceita reservas de até 15h. Só muda se ainda estiver no padrão de 8h.
    id: '022_estrela_max_15h',
    statements: () => [`UPDATE rooms SET max_minutes = 900 WHERE slug = 'estrela' AND max_minutes = 480`],
  },
  {
    // Com milhares de reservas, a lista de clientes (contagem e próxima reserva de cada um) e os relatórios
    // precisam achar as reservas por cliente/situação/data sem varrer a tabela inteira.
    id: '023_booking_indexes',
    statements: () => [
      `CREATE INDEX idx_bookings_user_status_start ON bookings (user_id, status, start_at)`,
      `CREATE INDEX idx_bookings_status_start ON bookings (status, start_at)`,
      `CREATE INDEX idx_bookings_date_status ON bookings (date, status)`,
    ],
  },
  {
    // Pacote de horas só para alguns clientes (lista de ids em JSON; vazio = todos os clientes).
    id: '025_package_clients',
    statements: () => [`ALTER TABLE hour_packages ADD COLUMN client_ids TEXT NULL`],
  },
  {
    // Primeiro acesso por código enviado ao e-mail (clientes vindos do sistema anterior).
    id: '024_first_login_code',
    statements: () => [
      `ALTER TABLE users ADD COLUMN login_code_hash VARCHAR(64) NULL`,
      `ALTER TABLE users ADD COLUMN login_code_expires VARCHAR(19) NULL`,
      `ALTER TABLE users ADD COLUMN login_code_sent_at VARCHAR(19) NULL`,
      `ALTER TABLE users ADD COLUMN login_code_attempts INT NOT NULL DEFAULT 0`,
      `ALTER TABLE users ADD COLUMN first_login_until VARCHAR(19) NULL`,
    ],
  },
  {
    // Foto de perfil do cliente (caminho do arquivo em /uploads).
    id: '026_user_avatar',
    statements: () => [`ALTER TABLE users ADD COLUMN avatar VARCHAR(255) NULL`],
  },
  {
    // Contratos dos clientes (cadastro: tipo, período, valor, vencimento, fidelidade e reajuste).
    id: '027_contracts',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS contracts (
        id ${pk()},
        user_id INT NOT NULL,
        kind VARCHAR(80) NOT NULL,
        unit VARCHAR(80) NOT NULL DEFAULT '',
        period VARCHAR(12) NOT NULL DEFAULT 'Mensal',
        signed_at VARCHAR(10) NULL,
        start_date VARCHAR(10) NOT NULL,
        end_date VARCHAR(10) NULL,
        fidelity_until VARCHAR(10) NULL,
        amount_cents INT NOT NULL DEFAULT 0,
        due_day INT NULL,
        private_office VARCHAR(80) NOT NULL DEFAULT '',
        created_by_name VARCHAR(120) NOT NULL DEFAULT '',
        last_adjustment VARCHAR(10) NULL,
        adjustment_index VARCHAR(20) NOT NULL DEFAULT '',
        active INT NOT NULL DEFAULT 1,
        notes TEXT NULL,
        legacy_key VARCHAR(120) NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_contracts_user ON contracts (user_id)`,
      `CREATE INDEX idx_contracts_legacy ON contracts (legacy_key)`,
    ],
  },
  {
    // Novo valor-base por hora (avulso) de cada sala. Reservas já feitas mantêm o valor com que foram criadas.
    id: '028_room_base_prices',
    statements: () => [
      async (tx) => {
        const prices = [
          { cents: 3140, slugs: ['brisa', 'sala-brisa'], names: ['Sala Brisa'] }, // Brisa
          { cents: 3860, slugs: ['flor', 'sala-flor'], names: ['Sala Flor'] }, // Flor
          { cents: 4400, slugs: ['sol', 'sala-sol', 'terra', 'sala-terra'], names: ['Sala Sol', 'Sala Terra'] }, // Premium (maca): Sol e Terra
          { cents: 4950, slugs: ['mar', 'sala-mar', 'arvore', 'sala-arvore'], names: ['Sala Mar', 'Sala Árvore', 'Sala Arvore'] }, // Premium (poltronas): Mar e Árvore
          { cents: 6020, slugs: ['cachoeira', 'sala-cachoeira'], names: ['Sala Cachoeira'] }, // Cachoeira
        ];
        for (const p of prices) {
          await tx.run(
            `UPDATE rooms SET price_cents = ? WHERE slug IN (${p.slugs.map(() => '?').join(', ')}) OR name IN (${p.names.map(() => '?').join(', ')})`,
            [p.cents, ...p.slugs, ...p.names],
          );
        }
      },
    ],
  },
  {
    // Plano Raiz (Ciclo Essencial): combo de 4 horas pré-pagas, com valor fechado por categoria de sala, válido por 30 dias.
    // Cada categoria é um pacote de horas "do plano" (hour_packages.plan_id): não aparece no catálogo de pacotes, só dentro do plano.
    id: '029_plano_raiz_combos',
    statements: () => [
      `ALTER TABLE hour_packages ADD COLUMN plan_id INT NULL`,
      async (tx) => {
        const plan = await tx.get("SELECT id FROM plans WHERE name = 'Plano Raiz'");
        if (!plan) return;
        const roomIds = async (slugs) => {
          const out = [];
          for (const slug of slugs) {
            const r = await tx.get('SELECT id FROM rooms WHERE slug = ? OR slug = ?', [slug, `sala-${slug}`]);
            if (r) out.push(Number(r.id));
          }
          return out;
        };
        const combos = [
          { name: 'Plano Raiz · Brisa', sub: 'Sala Brisa · 4 horas', cents: 11200, slugs: ['brisa'] },
          { name: 'Plano Raiz · Flor', sub: 'Sala Flor · 4 horas', cents: 13780, slugs: ['flor'] },
          { name: 'Plano Raiz · Premium Maca', sub: 'Salas Sol e Terra · 4 horas', cents: 16000, slugs: ['sol', 'terra'] },
          { name: 'Plano Raiz · Premium Poltronas', sub: 'Salas Mar e Árvore · 4 horas', cents: 18000, slugs: ['mar', 'arvore'] },
          { name: 'Plano Raiz · Cachoeira', sub: 'Sala Cachoeira · 4 horas', cents: 21850, slugs: ['cachoeira'] },
        ];
        const features = JSON.stringify(['4 horas pré-pagas, com valor fechado', 'Créditos válidos por 30 dias, não cumulativos', 'Gerencie seus agendamentos em Minhas reservas']);
        let order = 0;
        for (const c of combos) {
          order += 1;
          if (await tx.get('SELECT id FROM hour_packages WHERE name = ?', [c.name])) continue;
          const ids = await roomIds(c.slugs);
          await tx.run(
            `INSERT INTO hour_packages (name, subtitle, description, minutes, price_cents, validity_days, icon, featured, features, active, sort_order, room_ids, plan_id, created_at)
             VALUES (?, ?, ?, 240, ?, 30, 'sprout', 0, ?, 1, ?, ?, ?, ?)`,
            [c.name, c.sub, 'Combo do Plano Raiz: pague uma vez por ciclo e use as 4 horas nesta categoria de sala.', c.cents, features, order, ids.length ? JSON.stringify(ids) : null, Number(plan.id), nowStamp()],
          );
        }
        // O plano em si deixa de ter mensalidade única: o valor depende da categoria de sala escolhida.
        await tx.run(
          `UPDATE plans SET price_cents = 0, included_minutes = 0, subtitle = ?, price_label = ?, price_note = ?, cta_label = ?, features = ? WHERE id = ?`,
          [
            'Ciclo Essencial · Combo de 4 horas',
            'A partir de R$ 112,00',
            '/ciclo de 30 dias, 4 horas',
            'Escolher sala e contratar',
            JSON.stringify([
              'Combo de 4 horas pré-pagas, pago no cartão ou no Pix pelo app',
              'Valor fechado por categoria: Brisa, Flor, Premium Maca (Sol e Terra), Premium Poltronas (Mar e Árvore) e Cachoeira',
              'Créditos válidos por 30 dias, não cumulativos',
              'Gerencie seus agendamentos em Minhas reservas',
            ]),
            Number(plan.id),
          ],
        );
      },
    ],
  },
  {
    // Turno Fixo (Acolhimento Premium): um turno semanal fixo por mês (4 reservas), valor mensal fechado por categoria de sala.
    // Cada categoria é um pacote do plano (plan_id); a compra guarda o turno escolhido em `meta`.
    id: '030_turno_fixo',
    statements: () => [
      `ALTER TABLE plans ADD COLUMN kind VARCHAR(12) NULL`,
      `ALTER TABLE package_purchases ADD COLUMN meta TEXT NULL`,
      async (tx) => {
        // Instalação nova (sem salas) segue o catálogo padrão; isto vale só para quem já tem salas cadastradas.
        if (!Number((await tx.get('SELECT COUNT(*) AS n FROM rooms')).n)) return;
        if (await tx.get("SELECT id FROM plans WHERE name = 'Turno Fixo'")) return;
        await tx.run('UPDATE plans SET sort_order = sort_order + 1 WHERE sort_order >= 2');
        const features = JSON.stringify([
          'Seu turno semanal fixo: manhã (07h30 às 12h00), tarde (13h00 às 17h30) ou noite (18h00 às 22h00)',
          'Valor mensal fixo e irredutível por calendário (4 turnos por mês, sempre o mesmo valor)',
          'Primeiro pagamento antecipado no ato da contratação',
          'Opção de dupla de profissionais parceiros, com fatura única para o titular do contrato',
          'Há uma janela automática de 30 minutos entre os blocos da tarde e da noite',
        ]);
        const r = await tx.run(
          `INSERT INTO plans (name, description, included_minutes, unlimited, room_discount_percent, price_cents, active, sort_order, subtitle, icon, price_label, price_note, featured, features, layout, cta_label, contact_only, kind)
           VALUES ('Turno Fixo', ?, 0, 0, 0, 0, 1, 2, ?, 'sun', 'A partir de R$ 440,00', '/mês, 1 turno por semana', 0, ?, 'card', 'Escolher turno', 0, 'shift')`,
          ['Acolhimento Premium: a sua sala reservada no mesmo turno, toda semana, com valor mensal fechado.', 'Modalidade de turno fixo · recorrência mensal', features],
        );
        const planId = Number(r.insertId);
        const roomIds = async (slugs) => {
          const out = [];
          for (const slug of slugs) {
            const room = await tx.get('SELECT id FROM rooms WHERE slug = ? OR slug = ?', [slug, `sala-${slug}`]);
            if (room) out.push(Number(room.id));
          }
          return out;
        };
        const cats = [
          { name: 'Turno Fixo · Brisa', sub: 'Sala Brisa', cents: 44000, slugs: ['brisa'] },
          { name: 'Turno Fixo · Flor', sub: 'Sala Flor', cents: 54250, slugs: ['flor'] },
          { name: 'Turno Fixo · Premium Maca', sub: 'Salas Sol e Terra', cents: 62000, slugs: ['sol', 'terra'] },
          { name: 'Turno Fixo · Premium Poltrona', sub: 'Salas Mar e Árvore', cents: 69750, slugs: ['mar', 'arvore'] },
          { name: 'Turno Fixo · Cachoeira', sub: 'Sala Cachoeira', cents: 85200, slugs: ['cachoeira'] },
        ];
        let order = 100;
        for (const c of cats) {
          order += 1;
          const ids = await roomIds(c.slugs);
          await tx.run(
            `INSERT INTO hour_packages (name, subtitle, description, minutes, price_cents, validity_days, icon, featured, features, active, sort_order, room_ids, plan_id, created_at)
             VALUES (?, ?, ?, 1080, ?, 35, 'sun', 0, '[]', 1, ?, ?, ?, ?)`,
            [c.name, c.sub, 'Categoria do Turno Fixo: valor mensal para um turno por semana.', c.cents, order, ids.length ? JSON.stringify(ids) : null, planId, nowStamp()],
          );
        }
      },
    ],
  },
  {
    id: '031_plano_imersao',
    statements: () => [
      `ALTER TABLE hour_packages ADD COLUMN shift_key VARCHAR(16) NULL`,
      async (tx) => {
        if (!Number((await tx.get('SELECT COUNT(*) AS n FROM rooms')).n)) return;
        if (await tx.get("SELECT id FROM plans WHERE name = 'Plano Imersão'")) return;
        await tx.run('UPDATE plans SET sort_order = sort_order + 1 WHERE sort_order >= 3');
        const features = JSON.stringify([
          'Um dia fixo na semana, todas as semanas, com fechamento mensal pago na contratação',
          'Opção A · Horário comercial: 07h30 às 18h30',
          'Opção B · Integral diária: 07h00 às 22h00',
          'Valor mensal fechado, independe do número de semanas do mês',
          'Permitido compartilhamento com +2 profissionais parceiros',
        ]);
        const r = await tx.run(
          `INSERT INTO plans (name, description, included_minutes, unlimited, room_discount_percent, price_cents, active, sort_order, subtitle, icon, price_label, price_note, featured, features, layout, cta_label, contact_only, kind)
           VALUES ('Plano Imersão', ?, 0, 0, 0, 0, 1, 3, ?, 'mountain', 'A partir de R$ 920,00', '/mês, 1 dia fixo por semana', 0, ?, 'card', 'Escolher dia e horário', 0, 'immersion')`,
          ['A sala inteira no seu dia fixo da semana, em horário comercial ou o dia todo, com valor mensal fechado.', 'Dia fixo na semana · fechamento mensal', features],
        );
        const planId = Number(r.insertId);
        const roomIds = async (slugs) => {
          const out = [];
          for (const slug of slugs) {
            const room = await tx.get('SELECT id FROM rooms WHERE slug = ? OR slug = ?', [slug, `sala-${slug}`]);
            if (room) out.push(Number(room.id));
          }
          return out;
        };
        const cats = [
          { name: 'Brisa', sub: 'Sala Brisa', slugs: ['brisa'], commercial: 92000, full: 112000 },
          { name: 'Flor', sub: 'Sala Flor', slugs: ['flor'], commercial: 113000, full: 138000 },
          { name: 'Premium Maca', sub: 'Salas Sol e Terra', slugs: ['sol', 'terra'], commercial: 129000, full: 157000 },
          { name: 'Premium Poltrona', sub: 'Salas Mar e Árvore', slugs: ['mar', 'arvore'], commercial: 145000, full: 176500 },
          { name: 'Cachoeira', sub: 'Sala Cachoeira', slugs: ['cachoeira'], commercial: 176500, full: 215000 },
        ];
        let order = 200;
        for (const c of cats) {
          const ids = await roomIds(c.slugs);
          for (const [key, label, minutes] of [['commercial', 'Comercial', 2640], ['full', 'Integral', 3600]]) {
            order += 1;
            await tx.run(
              `INSERT INTO hour_packages (name, subtitle, description, minutes, price_cents, validity_days, icon, featured, features, active, sort_order, room_ids, plan_id, shift_key, created_at)
               VALUES (?, ?, ?, ?, ?, 35, 'mountain', 0, '[]', 1, ?, ?, ?, ?, ?)`,
              [`Imersão ${label} · ${c.name}`, c.sub, `Categoria do Plano Imersão (${label.toLowerCase()}): valor mensal para um dia fixo por semana.`, minutes, c[key], order, ids.length ? JSON.stringify(ids) : null, planId, key, nowStamp()],
            );
          }
        }
      },
    ],
  },
  {
    // Regras de contratação editáveis no painel (turnos, dias, nº de reservas, antecedência da renovação), em JSON.
    id: '032_plan_booking_config',
    statements: () => [`ALTER TABLE plans ADD COLUMN booking_config TEXT NULL`],
  },
  {
    id: '033_diaria_avulsa',
    statements: () => [
      async (tx) => {
        if (!Number((await tx.get('SELECT COUNT(*) AS n FROM rooms')).n)) return;
        if (await tx.get("SELECT id FROM plans WHERE name = 'Diária Avulsa'")) return;
        await tx.run('UPDATE plans SET sort_order = sort_order + 1 WHERE sort_order >= 4');
        const features = JSON.stringify([
          'Experiência de diária única: a sala só sua, das 07h00 às 22h00 (15 horas brutas)',
          'Você escolhe a data e a sala; sem mensalidade nem fidelidade',
          'Pagamento antecipado no ato da contratação',
        ]);
        const r = await tx.run(
          `INSERT INTO plans (name, description, included_minutes, unlimited, room_discount_percent, price_cents, active, sort_order, subtitle, icon, price_label, price_note, featured, features, layout, cta_label, contact_only, kind)
           VALUES ('Diária Avulsa', ?, 0, 0, 0, 0, 1, 4, ?, 'sun', 'A partir de R$ 320,00', '/diária, 07h às 22h', 0, ?, 'card', 'Escolher data', 0, 'daily')`,
          ['Experiência de diária avulsa única: um dia inteiro na sala, com valor fechado.', 'Diária avulsa · 07h00 às 22h00', features],
        );
        const planId = Number(r.insertId);
        const roomIds = async (slugs) => {
          const out = [];
          for (const slug of slugs) {
            const room = await tx.get('SELECT id FROM rooms WHERE slug = ? OR slug = ?', [slug, `sala-${slug}`]);
            if (room) out.push(Number(room.id));
          }
          return out;
        };
        const cats = [
          { name: 'Brisa', sub: 'Sala Brisa', slugs: ['brisa'], cents: 32000 },
          { name: 'Flor', sub: 'Sala Flor', slugs: ['flor'], cents: 39000 },
          { name: 'Premium Maca', sub: 'Salas Sol e Terra', slugs: ['sol', 'terra'], cents: 45000 },
          { name: 'Premium Poltrona', sub: 'Salas Mar e Árvore', slugs: ['mar', 'arvore'], cents: 51000 },
          { name: 'Cachoeira', sub: 'Sala Cachoeira', slugs: ['cachoeira'], cents: 62000 },
        ];
        let order = 300;
        for (const c of cats) {
          order += 1;
          const ids = await roomIds(c.slugs);
          await tx.run(
            `INSERT INTO hour_packages (name, subtitle, description, minutes, price_cents, validity_days, icon, featured, features, active, sort_order, room_ids, plan_id, created_at)
             VALUES (?, ?, ?, 900, ?, 35, 'sun', 0, '[]', 1, ?, ?, ?, ?)`,
            [`Diária Avulsa · ${c.name}`, c.sub, 'Categoria da Diária Avulsa: um dia, 07h às 22h.', c.cents, order, ids.length ? JSON.stringify(ids) : null, planId, nowStamp()],
          );
        }
      },
    ],
  },
  {
    // Integração com a Conexa: salas (local da Conexa ↔ sala daqui) e o registro do que chegou (webhook ou API).
    id: '034_conexa',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS conexa_places (
        place_id VARCHAR(20) NOT NULL PRIMARY KEY,
        name VARCHAR(160) NOT NULL DEFAULT '',
        room_id INT NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE TABLE IF NOT EXISTS conexa_events (
        id ${pk()},
        source VARCHAR(10) NOT NULL,
        kind VARCHAR(30) NOT NULL,
        booking_ref VARCHAR(20) NULL,
        status VARCHAR(10) NOT NULL,
        message VARCHAR(400) NOT NULL DEFAULT '',
        payload TEXT NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_conexa_events_created ON conexa_events (created_at)`,
    ],
  },
  {
    // Assinatura eletrônica dos contratos (Autentique): um envio por linha + registro do que chegou pelo webhook.
    id: '035_autentique',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS contract_signatures (
        id ${pk()},
        contract_id INT NOT NULL,
        document_id VARCHAR(80) NOT NULL UNIQUE,
        document_name VARCHAR(160) NOT NULL DEFAULT '',
        signer_name VARCHAR(120) NOT NULL DEFAULT '',
        signer_email VARCHAR(160) NOT NULL DEFAULT '',
        signer_public_id VARCHAR(60) NULL,
        sign_link VARCHAR(300) NULL,
        status VARCHAR(12) NOT NULL DEFAULT 'pending',
        sandbox INT NOT NULL DEFAULT 0,
        viewed_at VARCHAR(19) NULL,
        signed_at VARCHAR(19) NULL,
        rejected_at VARCHAR(19) NULL,
        sent_by INT NULL,
        created_at VARCHAR(19) NOT NULL,
        updated_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_contract_signatures_contract ON contract_signatures (contract_id)`,
      `CREATE TABLE IF NOT EXISTS autentique_events (
        id ${pk()},
        event_id VARCHAR(80) NULL,
        kind VARCHAR(40) NOT NULL,
        document_id VARCHAR(80) NULL,
        status VARCHAR(10) NOT NULL,
        message VARCHAR(400) NOT NULL DEFAULT '',
        payload TEXT NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_autentique_events_created ON autentique_events (created_at)`,
      `CREATE INDEX idx_autentique_events_event ON autentique_events (event_id)`,
    ],
  },
  {
    // Troca do Pagar.me pelo Asaas: o cliente ganha o id no Asaas e os ajustes de pagamento online perdem o nome do antigo gateway.
    id: '036_asaas',
    statements: () => [
      `ALTER TABLE users ADD COLUMN asaas_customer_id VARCHAR(40) NULL`,
      ...[['pagarme_enabled', 'online_enabled'], ['pagarme_methods', 'online_methods'], ['pagarme_expires_minutes', 'online_expires_minutes']].map(
        ([from, to]) => `UPDATE settings SET k = '${to}' WHERE k = '${from}' AND NOT EXISTS (SELECT 1 FROM (SELECT k FROM settings) AS s WHERE s.k = '${to}')`,
      ),
      `DELETE FROM settings WHERE k = 'pagarme_max_installments'`,
    ],
  },
  {
    // Política de cancelamento: sem custo até 24h antes, retenção de 30% (12h a 24h) e 60% (menos de 12h); crédito vale 30 dias a partir da data da reserva.
    // Só troca o que ainda está no valor padrão antigo, para não desfazer ajuste feito pela administração.
    id: '037_cancellation_policy',
    statements: () => [
      `UPDATE settings SET v = '24' WHERE k = 'cancel_min_hours' AND v = '2'`,
      `UPDATE settings SET v = '30' WHERE k = 'bank_credit_days' AND v = '90'`,
    ],
  },
  {
    // Intervalo de 1h entre reservas na mesma sala (arrumação e ar-condicionado). Só salas ainda sem intervalo; a recepção ajusta por sala.
    id: '038_room_buffer_60',
    statements: () => [`UPDATE rooms SET buffer_minutes = 60 WHERE buffer_minutes = 0`],
  },
  {
    // Desconto manual por cliente: percentual ou valor fixo por reserva, com prazo, limite de usos e salas escolhidas.
    // A reserva guarda qual desconto usou (discount_id) e quanto abateu (discount_cents); os usos são contados a partir dela.
    id: '039_client_discounts',
    statements: () => [
      `CREATE TABLE IF NOT EXISTS client_discounts (
        id ${pk()},
        user_id INT NOT NULL,
        kind VARCHAR(8) NOT NULL DEFAULT 'percent',
        percent INT NOT NULL DEFAULT 0,
        amount_cents INT NOT NULL DEFAULT 0,
        max_uses INT NOT NULL DEFAULT 1,
        expires_on VARCHAR(10) NOT NULL,
        room_ids VARCHAR(200) NOT NULL DEFAULT '',
        note VARCHAR(200) NOT NULL DEFAULT '',
        active INT NOT NULL DEFAULT 1,
        created_by INT NULL,
        created_at VARCHAR(19) NOT NULL
      )${tail()}`,
      `CREATE INDEX idx_client_discounts_user ON client_discounts (user_id)`,
      `ALTER TABLE bookings ADD COLUMN discount_id INT NULL`,
      `ALTER TABLE bookings ADD COLUMN discount_cents INT NOT NULL DEFAULT 0`,
    ],
  },
];

/**
 * No MySQL, ALTER TABLE/CREATE INDEX não voltam atrás se a migração falha no meio (o banco confirma cada um na hora).
 * Se a migração foi interrompida e roda de novo, a coluna ou o índice já existem: isso não pode derrubar o servidor.
 */
async function execTolerant(tx, sql) {
  try {
    await tx.exec(sql);
  } catch (err) {
    if (!/duplicate column name|duplicate key name|already exists/i.test(String(err?.message))) throw err;
    console.warn(`[db] já existia, seguindo: ${String(err.message).slice(0, 90)}`);
  }
}

export async function migrate() {
  await db.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (id VARCHAR(60) NOT NULL PRIMARY KEY, applied_at VARCHAR(19) NOT NULL)${tail()}`,
  );
  const done = new Set((await db.query('SELECT id FROM schema_migrations')).map((r) => r.id));
  for (const m of migrations) {
    if (done.has(m.id)) continue;
    await db.transaction(async (tx) => {
      for (const stmt of m.statements()) await (typeof stmt === 'function' ? stmt(tx) : execTolerant(tx, stmt));
      await tx.run('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)', [m.id, nowStamp()]);
    });
    console.log(`[db] migração aplicada: ${m.id}`);
  }
}

const DEFAULT_SETTINGS = {
  business_name: 'harmonizeoser',
  business_address: 'R. Visc. do Rio Branco, 1358 — Batel, Curitiba/PR',
  business_phone: '(41) 99999-9999',
  business_whatsapp: '5541999999999',
  business_email: 'ola@harmonizeoser.com.br',
  slot_step_minutes: '30',
  min_notice_minutes: '60',
  max_advance_days: '60',
  // Cancelar/alterar: sem custo até cancel_min_hours antes; entre cancel_mid_hours e esse prazo retém cancel_mid_fee_pct%; abaixo disso, cancel_low_fee_pct%.
  cancel_min_hours: '24',
  cancel_mid_hours: '12',
  cancel_mid_fee_pct: '30',
  cancel_low_fee_pct: '60',
  credit_max_reschedules: '2',
  max_upcoming_bookings: '20',
  max_recurrence_weeks: '12',
  require_approval: 'false',
  allow_signup: 'true',
  notice_message: '',
  pay_on_booking: 'false',
  booking_hold_minutes: '15',
  cart_hold_minutes: '30',
  online_enabled: 'false',
  online_methods: 'pix,credit_card,boleto',
  online_expires_minutes: '1440',
  invoice_due_day: '10',
  checkin_window_minutes: '15',
  overtime_grace_minutes: '10',
  overtime_charge: 'true',
  auto_close_minutes: '180',
  bank_credit_days: '30',
  usage_policy:
    'Aplicam-se orientações relacionadas ao uso do espaço, de acordo com as atividades que serão realizadas, sendo puramente legais sob a ótica comercial, jurídica, ética e moral.' +
    '\nRespeite o horário reservado, para que a próxima pessoa encontre a sala livre no horário combinado.',
};

const rooms = [
  ['Brisa', 'brisa', 'Sala de atendimento intimista', 2, 3500, 'sala-brisa.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'Luz natural', 'Café e água']],
  ['Flor', 'flor', 'Acolhedora, com atmosfera leve', 3, 4000, 'sala-flor.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'Luz natural', 'Café e água']],
  ['Cachoeira', 'cachoeira', 'Sala de atendimento para pequenos grupos', 4, 5500, 'sala-cachoeira.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'TV / tela', 'Café e água']],
  ['Terra', 'terra', 'Tons terrosos e muita calma', 3, 4500, 'sala-terra.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'Luz natural', 'Café e água']],
  ['Árvore', 'arvore', 'Ampla, ideal para oficinas e grupos', 6, 6500, 'sala-arvore.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'TV / tela', 'Quadro branco', 'Café e água']],
  ['Sol', 'sol', 'A mais iluminada da casa', 4, 6000, 'sala-sol.webp', ['Wi-Fi 500 Mbps', 'Ar-condicionado', 'Luz natural', 'Café e água']],
];

/** Plano em que todo cadastro novo começa (sem mensalidade, paga só as horas usadas). */
export const DEFAULT_PLAN_NAME = 'Modo Brisa';

// [nome, descrição, minutos incluídos por mês, ilimitado, desconto % nas horas extras, mensalidade em centavos]
const plans = [
  [DEFAULT_PLAN_NAME, 'Sublocação esporádica: pague só pelas horas que usar, sem mensalidade. Para quem valoriza a flexibilidade.', 0, 0, 0, 0],
  ['Plano Raiz', 'Combo de 4 horas pré-pagas para usar ao longo de 30 dias, com a hora a R$ 36,00. Base estável para atendimentos semanais.', 240, 0, 0, 14400],
  ['Plano Ecossistema', 'Pós-pago mensalista: use primeiro e pague depois, no dia 05 do mês seguinte. Para profissionais consolidados.', 0, 0, 0, 0],
];

/**
 * Vitrine dos planos atuais, como aparece no site. Aplicada uma vez por banco (`fillPlanShowcase`);
 * depois disso tudo é editado pelo painel (Planos).
 */
const PLAN_SHOWCASE = {
  [DEFAULT_PLAN_NAME]: {
    subtitle: 'Sublocação esporádica',
    description: 'Para quem valoriza a flexibilidade absoluta e o fluir do momento.',
    icon: 'leaf',
    price_label: 'R$ 27,00 a R$ 45,00',
    price_note: '/hora, conforme a sala',
    featured: 0,
    features: [
      'Sublocação por hora esporádica, sem mensalidades fixas',
      'Acesso livre e agendamento online prático em segundos',
      'Descontos automáticos para blocos de 4h, 6h ou 8h no mesmo dia',
    ],
    tiers: [],
    tiers_note: '',
  },
  'Plano Raiz': {
    subtitle: 'Combo de 4 horas',
    description: 'Dê sustentação e base estável para os seus atendimentos semanais.',
    icon: 'sprout',
    price_label: 'R$ 144,00',
    price_note: '/mês (a hora sai por R$ 36,00)',
    featured: 1,
    features: [
      'Lote de 4 horas pré-pagas, para usar com liberdade ao longo de 30 dias',
      'O formato ideal para quem tem ao menos um consultante fixo por semana',
      'Tarifa reduzida por hora em relação ao Modo Brisa',
      'Envio automático de convites personalizados (mapa e estacionamento) para seus atendidos',
    ],
    tiers: [],
    tiers_note: '',
  },
  'Plano Ecossistema': {
    subtitle: 'Pós-pago mensalista',
    description: 'A escolha prática para profissionais consolidados: liberdade e inteligência de caixa.',
    icon: 'tree',
    price_label: 'Usa primeiro',
    price_note: ', paga depois (dia 05)',
    featured: 0,
    features: [
      'Agende livremente e pague só no dia 05 do mês seguinte',
      'Total autonomia com senha eletrônica e reconhecimento facial na portaria 24h',
      'Depósito de garantia de R$ 400,00, 100% reembolsável ao término do contrato',
    ],
    tiers: [
      { label: 'De 10 a 29,5 horas no mês', benefit: '-R$ 2,00 de desconto por hora' },
      { label: 'De 30 a 49,5 horas no mês', benefit: '-R$ 6,00 de desconto por hora' },
      { label: 'Acima de 50 horas no mês', benefit: '-R$ 8,00 de desconto por hora' },
    ],
    tiers_note: 'Desconto progressivo por fidelidade.',
  },
};

/** Preenche a vitrine dos três planos atuais (uma vez por banco; nunca sobrescreve edições posteriores). */
async function fillPlanShowcase() {
  if (await db.get("SELECT k FROM settings WHERE k = 'plans_showcase'")) return;
  for (const [name, s] of Object.entries(PLAN_SHOWCASE)) {
    await db.run(
      `UPDATE plans SET subtitle = ?, description = ?, icon = ?, price_label = ?, price_note = ?, featured = ?, features = ?, tiers = ?, tiers_note = ? WHERE name = ?`,
      [s.subtitle, s.description, s.icon, s.price_label, s.price_note, s.featured, JSON.stringify(s.features), JSON.stringify(s.tiers), s.tiers_note, name],
    );
  }
  await db.run("INSERT INTO settings (k, v) VALUES ('plans_showcase', 'v1')");
}

/** Plano de escritório virtual, mostrado em faixa larga e contratado pelo WhatsApp. Criado uma vez por banco. */
const ADDRESS_PLAN = {
  name: 'Endereço Comercial',
  description: 'Use o endereço nobre do Edifício Hannover no seu site, cartão de visitas e Instagram, mantendo sua casa protegida. Inclui gestão profissional de correspondências para prestadores de serviços em áreas correlatas à saúde e bem-estar integrativo.',
  included_minutes: 0,
  unlimited: 0,
  room_discount_percent: 10, // "10% de desconto fixo em todas as sublocações de salas físicas"
  price_cents: 8700,
  sort_order: 3,
  subtitle: 'Escritório virtual',
  icon: 'building',
  price_label: 'R$ 87,00',
  price_note: '/mês',
  featured: 0,
  features: [
    'Contrato mínimo de 6 meses.',
    'R$ 939,60/ano (equivale a R$ 78,30/mês, 10% off à vista)',
    'Clientes do Endereço Comercial têm 10% de desconto fixo em todas as sublocações de salas físicas.',
  ],
  layout: 'banner',
  headline: 'Nosso Endereço Comercial Premium.',
  cta_label: 'Contratar Endereço Comercial',
  contact_only: 1,
};

async function addAddressPlan() {
  if (await db.get("SELECT k FROM settings WHERE k = 'plans_address'")) return;
  const p = ADDRESS_PLAN;
  if (!(await db.get('SELECT id FROM plans WHERE name = ?', [p.name]))) {
    await db.run(
      `INSERT INTO plans (name, description, included_minutes, unlimited, room_discount_percent, price_cents, sort_order,
                          subtitle, icon, price_label, price_note, featured, features, tiers, tiers_note, layout, headline, cta_label, contact_only)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '', ?, ?, ?, ?)`,
      [p.name, p.description, p.included_minutes, p.unlimited, p.room_discount_percent, p.price_cents, p.sort_order,
        p.subtitle, p.icon, p.price_label, p.price_note, p.featured, JSON.stringify(p.features), p.layout, p.headline, p.cta_label, p.contact_only],
    );
  }
  await db.run("INSERT INTO settings (k, v) VALUES ('plans_address', 'v1')");
}

/** Planos da primeira versão do sistema, substituídos pelo catálogo atual (ver `swapPlanCatalog`). */
const LEGACY_PLAN_NAMES = ['Avulso', 'Day Pass', 'Flex', 'Sala Privativa'];

/**
 * Troca única do catálogo de planos: cria os planos atuais, passa quem estava num plano antigo para o plano padrão
 * e apaga os antigos (com as trocas de plano deles que ainda aguardavam pagamento). Só roda uma vez por banco;
 * planos criados depois pela administração nunca são tocados.
 */
async function swapPlanCatalog() {
  if (await db.get("SELECT k FROM settings WHERE k = 'plans_catalog'")) return;

  let order = 0;
  for (const [name, description, minutes, unlimited, discount, price] of plans) {
    if (!(await db.get('SELECT id FROM plans WHERE name = ?', [name]))) {
      await db.run(
        'INSERT INTO plans (name, description, included_minutes, unlimited, room_discount_percent, price_cents, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [name, description, minutes, unlimited, discount, price, order],
      );
    }
    order++;
  }

  const legacy = await db.query(`SELECT id FROM plans WHERE name IN (${LEGACY_PLAN_NAMES.map(() => '?').join(',')})`, LEGACY_PLAN_NAMES);
  if (legacy.length) {
    const ids = legacy.map((p) => Number(p.id));
    const marks = ids.map(() => '?').join(',');
    const fallback = await db.get('SELECT id FROM plans WHERE name = ?', [DEFAULT_PLAN_NAME]);
    await db.transaction(async (tx) => {
      await tx.run(`UPDATE users SET plan_id = ? WHERE plan_id IN (${marks})`, [fallback.id, ...ids]);
      await tx.run(`DELETE FROM receivables WHERE status = 'pending' AND plan_id IN (${marks})`, ids);
      await tx.run(`DELETE FROM plans WHERE id IN (${marks})`, ids);
    });
  }
  await db.run("INSERT INTO settings (k, v) VALUES ('plans_catalog', 'v2')");
}

export async function seed() {
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    const has = await db.get('SELECT k FROM settings WHERE k = ?', [k]);
    if (!has) await db.run('INSERT INTO settings (k, v) VALUES (?, ?)', [k, v]);
  }

  const hours = await db.get('SELECT COUNT(*) AS n FROM business_hours');
  if (!Number(hours.n)) {
    for (let d = 0; d < 7; d++) {
      const open = d >= 1 && d <= 6;
      const [o, c] = d === 6 ? ['09:00', '13:00'] : ['08:00', '20:00'];
      await db.run('INSERT INTO business_hours (weekday, is_open, open_time, close_time) VALUES (?, ?, ?, ?)', [d, open ? 1 : 0, o, c]);
    }
  }

  await swapPlanCatalog();
  await fillPlanShowcase();
  await addAddressPlan();

  const roomCount = await db.get('SELECT COUNT(*) AS n FROM rooms');
  if (!Number(roomCount.n)) {
    let i = 0;
    for (const [name, slug, tagline, capacity, price, img, amenities] of rooms) {
      await db.run(
        `INSERT INTO rooms (name, slug, tagline, description, capacity, price_cents, image, amenities, min_minutes, max_minutes, sort_order, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 60, 480, ?, ?)`,
        [
          `Sala ${name}`,
          slug,
          tagline,
          `Ambiente privativo no harmonizeoser, pensado para atendimentos, reuniões e encontros com calma e bem-estar. ${tagline}.`,
          capacity,
          price,
          `/assets/salas/${img}`,
          JSON.stringify(amenities),
          i++,
          nowStamp(),
        ],
      );
    }
  }

  for (const p of DEFAULT_PROFILES) {
    const has = await db.get('SELECT id FROM access_profiles WHERE name = ?', [p.name]);
    if (!has) {
      await db.run(
        'INSERT INTO access_profiles (name, description, permissions, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        [p.name, p.description, JSON.stringify(p.permissions), p.is_system, nowStamp(), nowStamp()],
      );
    }
  }
  const fullProfile = await db.get('SELECT id FROM access_profiles WHERE is_system = 1 ORDER BY id LIMIT 1');
  // Quem já era administrador antes dos perfis passa a ter o perfil "Administrador" (acesso total).
  await db.run("UPDATE users SET profile_id = ? WHERE role = 'admin' AND profile_id IS NULL", [fullProfile.id]);

  const admin = await db.get('SELECT id FROM users WHERE role = ? LIMIT 1', ['admin']);
  if (!admin) {
    const password = config.admin.password || (config.isProd ? crypto.randomBytes(9).toString('base64url') : 'admin123');
    await db.run(
      `INSERT INTO users (name, email, password, role, profile_id, created_at, updated_at) VALUES (?, ?, ?, 'admin', ?, ?, ?)`,
      [config.admin.name, config.admin.email, await bcrypt.hash(password, 10), fullProfile.id, nowStamp(), nowStamp()],
    );
    if (config.isProd && !config.admin.password) {
      console.log(`[seed] Administrador criado: ${config.admin.email} / senha temporária: ${password} (troque após o primeiro acesso)`);
    } else {
      console.log(`[seed] Administrador criado: ${config.admin.email}`);
    }
  }

  if (config.seedDemo) await seedDemo();
}

async function seedDemo() {
  const exists = await db.get('SELECT id FROM users WHERE email = ?', ['cliente@exemplo.com']);
  if (exists) return;

  const raiz = await db.get("SELECT id FROM plans WHERE name = 'Plano Raiz'");
  const hash = await bcrypt.hash('cliente123', 10);
  const people = [
    ['Sergio Pimenta', 'cliente@exemplo.com', '(41) 99999-0001', 'Pimenta Psicologia', raiz.id],
    ['Marina Albuquerque', 'marina@exemplo.com', '(41) 99999-0002', 'Terapeuta integrativa', raiz.id],
    ['Caio Fontana', 'caio@exemplo.com', '(41) 99999-0003', 'Fontana Consultoria', null],
    ['Helena Duarte', 'helena@exemplo.com', '(41) 99999-0004', 'Duarte Nutrição', null],
  ];
  const ids = [];
  for (const [name, email, phone, company, plan] of people) {
    const r = await db.run(
      `INSERT INTO users (name, email, password, role, phone, company, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'client', ?, ?, ?, ?, ?)`,
      [name, email, hash, phone, company, plan, nowStamp(), nowStamp()],
    );
    ids.push(r.insertId);
  }

  const roomRows = await db.query('SELECT id, price_cents FROM rooms ORDER BY sort_order');
  const today = nowLocal().date;
  // [dias à frente, sala, cliente, início, fim, título]
  const samples = [
    [0, 0, 0, '09:00', '10:00', 'Atendimento — Ana'],
    [0, 1, 1, '14:00', '16:00', 'Oficina de respiração'],
    [0, 2, 1, '10:00', '11:30', 'Sessão de terapia'],
    [0, 3, 2, '15:00', '16:00', 'Consulta nutricional'],
    [1, 3, 3, '09:30', '11:00', 'Reunião de planejamento'],
    [1, 4, 2, '13:00', '15:00', 'Grupo de estudos'],
    [2, 5, 3, '16:00', '17:00', 'Atendimento'],
    [2, 1, 0, '10:00', '12:00', 'Workshop'],
    [3, 0, 0, '11:00', '12:00', 'Atendimento — Bruno'],
  ];
  const usedByUser = new Map(); // minutos incluídos já consumidos no mês (Plano Raiz = 240 min, sem desconto)
  for (const [offset, r, u, s, e, title] of samples) {
    const date = addDays(today, offset);
    if (weekdayOf(date) === 0) continue;
    const room = roomRows[r];
    const minutes = toMin(e) - toMin(s);
    const hasPlan = u <= 1;
    const usedKey = `${u}-${date.slice(0, 7)}`;
    const included = hasPlan ? Math.min(minutes, Math.max(0, 240 - (usedByUser.get(usedKey) || 0))) : 0;
    usedByUser.set(usedKey, (usedByUser.get(usedKey) || 0) + included);
    const price = Math.round(((room.price_cents * (minutes - included)) / 60));
    await db.run(
      `INSERT INTO bookings (code, room_id, user_id, date, start_time, end_time, start_at, end_at, status, title, attendees, total_minutes, included_minutes, price_cents, payment_status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `HZ-DEMO${r}${u}${offset}`,
        room.id, ids[u], date, s, e, `${date} ${s}`, `${date} ${e}`, title, minutes,
        included, price, price ? 'pending' : 'none', ids[u], nowStamp(), nowStamp(),
      ],
    );
  }
  console.log('[seed] Dados de demonstração criados (cliente@exemplo.com).');
}
