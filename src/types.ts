export type Role = 'admin' | 'client';

/** Ícones disponíveis para o cartão do plano. */
export type PlanIconKey = 'leaf' | 'sprout' | 'tree' | 'flower' | 'sun' | 'mountain' | 'building';

/** Como o plano aparece para o cliente (editado pela administração em Planos). */
export interface PlanShowcase {
  subtitle: string;
  icon: PlanIconKey | '';
  /** Destaque de preço (ex.: "R$ 144,00" ou "Usa primeiro"); vazio = usa a mensalidade do plano. */
  price_label: string;
  /** Texto menor ao lado do preço (ex.: "/mês (a hora sai por R$ 36,00)"). */
  price_note: string;
  featured: boolean;
  features: string[];
  tiers: { label: string; benefit: string }[];
  tiers_note: string;
  /** `banner`: faixa larga com título grande, como o Endereço Comercial. */
  layout: 'card' | 'banner';
  /** Título grande da faixa (vazio = nome do plano). */
  headline: string;
  /** Texto do botão de contratação. */
  cta_label: string;
  /** Contratado pelo WhatsApp, sem assinatura nem pagamento online na tela. */
  contact_only: boolean;
}

export interface Plan extends PlanShowcase {
  id: number;
  name: string;
  description: string;
  included_minutes: number;
  unlimited: boolean;
  room_discount_percent: number;
  price_cents: number;
  active: boolean;
  sort_order: number;
  users_count?: number;
}

/** Nível de acesso a uma área do painel: sem acesso, só consulta ou consulta e alteração. */
export type AccessLevel = 'none' | 'view' | 'edit';
export type ModuleKey =
  | 'dashboard' | 'agenda' | 'bookings' | 'clients' | 'birthdays' | 'packages' | 'hour_bank' | 'rooms' | 'plans' | 'blocks' | 'finance'
  | 'reports' | 'qrcodes' | 'email_templates' | 'settings' | 'profiles';
export type Permissions = Record<ModuleKey, AccessLevel>;

export interface AccessModule { key: ModuleKey; label: string; description: string }

export interface AccessProfile {
  id: number;
  name: string;
  description: string;
  is_system: boolean;
  permissions: Permissions;
  users_count: number;
}

export interface ProfileUser {
  id: number;
  name: string;
  email: string;
  role: Role;
  profile_id: number | null;
  profile_name: string | null;
  last_login_at: string | null;
}

export interface User {
  id: number;
  name: string;
  email: string;
  role: Role;
  profile_name?: string | null;
  permissions: Permissions;
  birth_date?: string;
  /** Foto de perfil (endereço da imagem); vazio = sem foto. */
  avatar?: string;
  phone: string;
  document: string;
  company: string;
  plan: { id: number; name: string; included_minutes: number; unlimited: boolean } | null;
}

export interface Room {
  id: number;
  name: string;
  slug: string;
  tagline: string;
  description: string;
  capacity: number;
  price_cents: number;
  image: string;
  amenities: string[];
  min_minutes: number;
  max_minutes: number;
  buffer_minutes: number;
  active: boolean;
  sort_order: number;
  bookings_count?: number;
}

export type BookingStatus = 'pending' | 'confirmed' | 'cancelled' | 'no_show';
export type DisplayStatus = BookingStatus | 'completed';
export type PaymentStatus = 'none' | 'pending' | 'paid';

export interface Booking {
  id: number;
  code: string;
  room: { id: number; name: string; slug: string; image: string };
  user?: { id: number; name: string; email: string; phone: string; company: string };
  date: string;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  display_status: DisplayStatus;
  title: string;
  notes: string;
  attendees: number;
  total_minutes: number;
  included_minutes: number;
  /** Minutos pagos com o saldo de um pacote de horas. */
  package_minutes: number;
  price_cents: number;
  /** Quanto o desconto manual da recepção abateu nesta reserva (0 = sem desconto). */
  discount_cents?: number;
  payment_status: PaymentStatus;
  series_id: string | null;
  created_at: string;
  cancelled_at: string | null;
  cancel_reason: string | null;
  /** Percentual do valor retido se o cliente cancelar ou alterar agora (0 = sem custo). */
  fee_pct?: number;
  /** Só na resposta de uma alteração: taxa lançada por mudar dia/horário/sala em cima da hora. */
  alteration_fee_pct?: number;
  alteration_fee_cents?: number;
  can_cancel: boolean;
  can_edit: boolean;
  awaiting_payment: boolean;
  hold_until: string | null;
  /** E-mails convidados (só o dono e a administração enxergam). */
  guests?: string[];
  /** Convidados com nome e e-mail. */
  guest_list?: Guest[];
  checked_in_at: string | null;
  check_in_method: 'app' | 'qr' | 'admin' | null;
  checked_out_at: string | null;
  check_out_method: 'app' | 'qr' | 'admin' | 'auto' | null;
  overtime_minutes: number;
  overtime_cents: number;
  overtime_payment_status: PaymentStatus;
  session: BookingSession;
}

export type SessionState = 'upcoming' | 'awaiting_checkin' | 'in_use' | 'overtime' | 'done' | 'no_checkin';

export interface BookingSession {
  state: SessionState | null;
  can_check_in: boolean;
  can_check_out: boolean;
  check_in_opens_at: string;
  live_overtime_minutes: number;
}

export interface CheckoutPreview {
  over_minutes: number;
  grace_minutes: number;
  overtime_minutes: number;
  overtime_cents: number;
  charge: boolean;
}

export interface RoomSessionResponse {
  room: Room;
  booking: Booking | null;
  next: Booking | null;
  overtime_estimate: { minutes: number; cents: number } | null;
  settings: PublicSettings;
}

export interface LiveRoom {
  room: { id: number; name: string; slug: string; image: string };
  state: 'free' | 'in_use' | 'overtime' | 'awaiting_checkin';
  booking: Booking | null;
  next: { date: string; start_time: string; client: string } | null;
}

export interface BusinessHours {
  weekday: number;
  is_open: boolean;
  open_time: string;
  close_time: string;
}

export interface PublicSettings {
  business_name: string;
  business_address: string;
  business_phone: string;
  business_whatsapp: string;
  business_email: string;
  slot_step_minutes: number;
  min_notice_minutes: number;
  max_advance_days: number;
  /** Cancelar/alterar sem custo até essas horas antes; depois, retenção (faixas abaixo). */
  cancel_min_hours: number;
  cancel_mid_hours: number;
  cancel_mid_fee_pct: number;
  cancel_low_fee_pct: number;
  credit_max_reschedules: number;
  max_recurrence_weeks: number;
  require_approval: boolean;
  allow_signup: boolean;
  notice_message: string;
  usage_policy: string;
  /** Validade (dias, a partir da data da reserva) das horas devolvidas por reservas canceladas; 0 = sem validade. */
  bank_credit_days: number;
  checkin_window_minutes: number;
  overtime_grace_minutes: number;
  overtime_charge: boolean;
  online_payments: boolean;
  pay_on_booking: boolean;
}

export interface AdminSettings extends PublicSettings {
  max_upcoming_bookings: number;
  auto_close_minutes: number;
  invoice_due_day: number;
  pay_on_booking: boolean;
  booking_hold_minutes: number;
  /** Quanto tempo uma reserva fica guardada no carrinho. */
  cart_hold_minutes: number;
  online_enabled: boolean;
  online_methods: string;
  online_expires_minutes: number;
}

export interface Slot {
  time: string;
  state: 'free' | 'booked' | 'blocked' | 'past';
  mine?: boolean;
}

export interface DayAvailability {
  date: string;
  open: boolean;
  open_time?: string;
  close_time?: string;
  step: number;
  beyond: boolean;
  rooms: { room: Room; open: boolean; slots: Slot[] }[];
}

export interface MonthDay {
  date: string;
  state: 'past' | 'beyond' | 'closed' | 'available' | 'full';
  free_slots?: number;
  mine?: boolean;
}

export interface Block {
  id: number;
  room_id: number | null;
  room_name?: string | null;
  start_at: string;
  end_at: string;
  reason: string;
}

export interface Statement {
  /** Mês do extrato (AAAA-MM); vazio quando o período é personalizado. */
  month: string;
  /** Primeiro e último dia cobertos pelo extrato. */
  from: string;
  to: string;
  plan: { id: number; name: string; included_minutes: number | null; unlimited: boolean; room_discount_percent: number } | null;
  included_total: number | null;
  included_used: number;
  included_remaining: number | null;
  totals: { bookings: number; minutes: number; amount_cents: number; paid_cents: number; pending_cents: number; overtime_cents: number };
  bookings: Booking[];
}

export interface Guest { name: string; email: string }

export type ContractStatus = 'active' | 'ending' | 'ended' | 'inactive';

/** Contrato de um cliente (cadastro: tipo, período, valor, vencimento, fidelidade e reajuste). */
export interface Contract {
  id: number;
  user_id: number;
  client_name: string;
  client_code: string;
  kind: string;
  unit: string;
  period: string;
  signed_at: string;
  start_date: string;
  end_date: string;
  fidelity_until: string;
  amount_cents: number;
  due_day: number | null;
  private_office: string;
  created_by_name: string;
  last_adjustment: string;
  adjustment_index: string;
  active: boolean;
  notes: string;
  status: ContractStatus;
  created_at: string;
}

/** Envio de um contrato para assinatura eletrônica (Autentique). */
export interface ContractSignature {
  id: number;
  contract_id: number;
  document_name: string;
  signer_name: string;
  signer_email: string;
  sign_link: string | null;
  status: 'pending' | 'viewed' | 'signed' | 'rejected';
  sandbox: boolean;
  viewed_at: string;
  signed_at: string;
  rejected_at: string;
  created_at: string;
}

/** Convidado na seção Convidados dos clientes (importado do sistema anterior ou gravado a cada reserva). */
export interface ClientGuest {
  id: number;
  user_id: number | null;
  client_code: string;
  client_name: string;
  host_name: string;
  name: string;
  email: string;
  unit: string;
  invite_date: string;
  invite_start: string;
  invite_end: string;
  linked: boolean;
  booking_id: number | null;
  legacy_id: string;
  created_at: string;
}

export interface Client {
  id: number;
  name: string;
  /** Foto de perfil (endereço da imagem); vazio = sem foto. */
  avatar?: string;
  email: string;
  role: Role;
  profile_id: number | null;
  profile_name: string | null;
  phone: string;
  document: string;
  company: string;
  /** Cliente cadastrado sem e-mail (ex.: vindo de outro sistema): `email` vem vazio e ele ainda não entra no sistema. */
  has_email: boolean;
  /** Número do cliente no sistema de onde foi importado. */
  legacy_code: string;
  city: string;
  state: string;
  /** Etiquetas separadas por vírgula (ex.: "Eventos, Pré-Pago"). */
  tags: string;
  /** Data (AAAA-MM-DD) em que começou no plano atual, quando conhecida. */
  plan_since: string;
  birth_date: string;
  plan_id: number | null;
  plan_name: string | null;
  notes: string;
  active: boolean;
  last_login_at: string | null;
  created_at: string;
  bookings_count?: number;
  next_booking?: string | null;
}

export interface Birthday {
  id: number;
  name: string;
  email: string;
  phone: string;
  company: string;
  plan_name: string | null;
  birth_date: string;
  day: number;
  date: string;
  turning_age: number | null;
  is_today: boolean;
  email_sent: boolean;
}

/** Pessoa ligada a um cliente: o titular, sócios ou responsáveis. */
export interface ClientPerson {
  id: number;
  user_id: number;
  name: string;
  gender: '' | 'Masculino' | 'Feminino';
  birth_date: string;
  email: string;
  phone: string;
  phone2: string;
  role: string;
  rg: string;
  cpf: string;
  signs_contract: boolean;
  guarantor: boolean;
  active: boolean;
  /** Pessoa principal do cliente: os dados de contato dela vão para o cadastro. */
  is_primary: boolean;
  legacy_id: string;
}

export interface EmailTemplateValues {
  subject: string;
  title: string;
  body: string;
  cta_label: string;
}

export interface EmailTemplate {
  key: string;
  group: string;
  name: string;
  description: string;
  recipient: string;
  locked: boolean;
  has_details: boolean;
  has_button: boolean;
  variables: { name: string; label: string }[];
  defaults: EmailTemplateValues;
  values: EmailTemplateValues;
  enabled: boolean;
  customized: boolean;
  updated_at: string | null;
}

/* ---------- Financeiro ---------- */

export type PayMethod = 'pix' | 'boleto' | 'cartao' | 'dinheiro' | 'transferencia' | 'outro';
export type FinStatus = 'open' | 'overdue' | 'paid';

export interface Receivable {
  kind: 'invoice' | 'manual';
  key: string;
  id?: number;
  user: { id: number; name: string; email: string; company: string } | null;
  month?: string;
  description: string;
  category: string;
  bookings?: number;
  amount_cents: number;
  paid_cents: number;
  open_cents: number;
  due_date: string;
  status: FinStatus;
  paid_at?: string | null;
  payment_method?: PayMethod | null;
  notes?: string;
  series_id?: string | null;
  ref?: string | null;
}

export interface ReceivableTotals { amount_cents: number; paid_cents: number; open_cents: number; overdue_cents: number; count: number }

export interface InvoiceLine {
  id: number; code: string; date: string; start_time: string; end_time: string; room: string; status: BookingStatus;
  price_cents: number; payment_status: PaymentStatus; paid_at: string | null; payment_method: PayMethod | null;
  overtime_cents: number; overtime_minutes: number; overtime_payment_status: PaymentStatus;
  overtime_paid_at: string | null; overtime_payment_method: PayMethod | null;
}

export interface Payable {
  id: number;
  description: string;
  supplier: string;
  category: string;
  amount_cents: number;
  due_date: string;
  status: FinStatus;
  paid_at: string | null;
  payment_method: PayMethod | null;
  notes: string;
  series_id: string | null;
}

export interface Movement {
  id: string;
  date: string;
  type: 'in' | 'out';
  category: string;
  party: string;
  description: string;
  method: PayMethod | null;
  amount_cents: number;
  balance_cents: number;
}

export interface CashMonth { month: string; in_cents: number; out_cents: number; result_cents: number }

export interface FinanceOverview {
  month: string;
  cash: { in_cents: number; out_cents: number; result_cents: number };
  billed_cents: number;
  receivable: { open_cents: number; overdue_cents: number; count: number };
  payable: { open_cents: number; overdue_cents: number; due_7d_cents: number; count: number };
  series: CashMonth[];
  by_room: { name: string; total_cents: number; bookings: number }[];
  by_method: { method: PayMethod; total_cents: number }[];
  expenses_by_category: { category: string; total_cents: number }[];
  top_debtors: { user: { id: number; name: string; email: string; company: string }; open_cents: number; overdue_cents: number }[];
  next_receivables: { key: string; description: string; party: string; due_date: string; open_cents: number; status: FinStatus }[];
  next_payables: { id: number; description: string; party: string; due_date: string; amount_cents: number; status: FinStatus }[];
}

/* ---------- Pagamento online (Asaas) ---------- */

/** Pacote de horas à venda (configurado pela administração em Pacotes de horas). */
export interface HourPackage {
  id: number;
  /** Plano ao qual o pacote pertence (combo); null = pacote avulso do catálogo. */
  plan_id: number | null;
  /** Horário do combo (Plano Imersão); null nos demais. */
  shift_key?: ShiftKey | null;
  name: string;
  subtitle: string;
  description: string;
  minutes: number;
  price_cents: number;
  /** Dias de validade a partir do pagamento; 0 = sem validade. */
  validity_days: number;
  icon: PlanIconKey | '';
  featured: boolean;
  features: string[];
  active: boolean;
  sort_order: number;
  /** Salas em que as horas valem (ids); lista vazia = todas as salas. */
  room_ids: number[];
  /** Nomes das salas acima (vazio = todas as salas). */
  rooms: string[];
  /** Clientes para quem o pacote aparece (ids); lista vazia = todos os clientes. */
  client_ids: number[];
  /** Os mesmos clientes, com nome (só na administração). */
  clients: { id: number; name: string }[];
  /** Quantas vezes já foi vendido (só na administração). */
  sold_count?: number;
}

/** De onde vêm as horas de um lote do banco de horas. */
export type LotSource = 'package' | 'cancellation' | 'manual';

/** Um lote do banco de horas: o que sobra de uma compra, de uma reserva paga e cancelada ou de um ajuste da recepção. */
export interface PackageLot {
  id: number;
  source: LotSource;
  name: string;
  note: string;
  minutes_total: number;
  expires_at: string | null;
  remaining: number;
  created_at: string;
  /** Salas em que o lote vale (ids); lista vazia = qualquer sala. */
  room_ids: number[];
  /** Nomes das salas acima (vazio = qualquer sala). */
  rooms: string[];
  /** Reserva que gerou o crédito (só quando a origem é um cancelamento). */
  origin_booking: { code: string; room: string; date: string; start_time: string } | null;
}

export interface BankClient {
  user_id: number;
  name: string;
  email: string;
  phone: string;
  minutes_available: number;
  lots: PackageLot[];
}

export interface BankOverview {
  clients: BankClient[];
  totals: { clients: number; minutes: number; expiring_minutes: number; by_source: Record<LotSource, number> };
}

export interface ClientPackages {
  packages: HourPackage[];
  balance: { minutes_available: number; lots: PackageLot[] };
  pending_package_id: number | null;
  online_payments: boolean;
}

export interface PackagePurchase {
  id: number;
  user_id: number;
  user_name: string;
  user_email: string;
  name: string;
  minutes_total: number;
  minutes_left: number;
  price_cents: number;
  status: 'pending' | 'paid' | 'cancelled';
  display_status: 'pending' | 'paid' | 'cancelled' | 'expired';
  paid_at: string | null;
  expires_at: string | null;
  created_at: string;
}

/** Plano como o cliente o vê na hora de escolher. */
export interface ClientPlan extends PlanShowcase {
  /** Combos do plano (ex.: Plano Raiz): um pacote de horas por categoria de sala. */
  /** Plano de turno fixo (Acolhimento Premium): vem '' nos demais. */
  kind: string;
  /** Turno fixo: horários dos turnos, dias em que cada um cabe e o ciclo em andamento. */
  shift: ShiftInfo | null;
  combos: HourPackage[];
  /** Ciclo do combo em andamento (horas que sobram e validade); null quando não há. */
  combo_cycle: { expires_at: string | null; remaining: number; name: string } | null;
  id: number;
  name: string;
  description: string;
  included_minutes: number;
  unlimited: boolean;
  room_discount_percent: number;
  price_cents: number;
}

export interface ClientPlans {
  plans: ClientPlan[];
  current_plan_id: number | null;
  /** Plano escolhido que ainda aguarda o pagamento. */
  pending_plan_id: number | null;
  online_payments: boolean;
}

export interface OnlinePayment {
  id: number;
  user_id: number;
  user_name?: string;
  user_email?: string;
  kind: 'invoice' | 'booking' | 'receivable' | 'cart';
  description: string;
  amount_cents: number;
  status: 'pending' | 'paid' | 'failed' | 'canceled';
  display_status: 'pending' | 'paid' | 'failed' | 'canceled' | 'expired';
  method: PayMethod | null;
  paid_at: string | null;
  expires_at: string | null;
  checkout_url: string | null;
  pix_qr_code: string | null;
  needs_review: boolean;
  note: string | null;
  created_at: string;
}

export interface GatewayStatus {
  api_key_configured: boolean;
  mode: 'none' | 'sandbox' | 'production';
  webhook_token_configured: boolean;
  webhook_url: string;
  api_url: string | null;
}

/** O que o popup de reserva precisa para oferecer o pagamento na hora. */
export interface PaymentConfig {
  pay_on_booking: boolean;
  methods: ('pix' | 'credit_card')[];
  hold_minutes: number;
  /** Carrinho disponível (pagamento online ligado). */
  cart_enabled?: boolean;
}

export type ShiftKey = 'morning' | 'afternoon' | 'night' | 'commercial' | 'full';

export interface ShiftInfo {
  /** 'shift' = Turno Fixo; 'immersion' = Plano Imersão (dia fixo, horário comercial ou integral). */
  mode: 'shift' | 'immersion' | 'daily';
  shifts: Partial<Record<ShiftKey, { label: string; start: string; end: string }>>;
  /** Para cada dia da semana (0 = domingo), em quais turnos o espaço está aberto. */
  availability: { weekday: number; name: string; shifts: Record<ShiftKey, boolean> }[];
  sessions: number;
  cycle: { last_date: string; remaining_sessions: number; can_renew: boolean; slot: { room_id: number; weekday: number; shift: ShiftKey } } | null;
}

/** Regras de contratação de um plano, como a administração edita (categorias de sala, turnos, dias). */
export interface PlanBooking {
  kind: string | null;
  shift_plan: boolean;
  config: {
    sessions: number;
    renew_days: number;
    weekdays: number[];
    shifts: { key: ShiftKey; label: string; start: string; end: string; active: boolean }[];
  } | null;
  categories: HourPackage[];
  rooms: { id: number; name: string }[];
}

export interface ShiftPreview {
  ok: boolean;
  amount_cents: number;
  minutes: number;
  window: { label: string; start: string; end: string };
  room: { id: number; name: string };
  renewal: boolean;
  dates: { date: string; ok: boolean; reason: string }[];
}

/** Desconto manual dado pela recepção a um cliente (percentual ou valor fixo por reserva). */
export interface ClientDiscount {
  id: number;
  user_id: number;
  kind: 'percent' | 'fixed';
  percent: number;
  amount_cents: number;
  max_uses: number;
  used: number;
  expires_on: string;
  /** Vazio = vale em todas as salas. */
  room_ids: number[];
  note: string;
  status: 'active' | 'expired' | 'exhausted' | 'cancelled';
  created_at: string;
}
