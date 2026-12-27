import http from 'node:http';

/**
 * Asaas de mentira: imita só o que o sistema usa (clientes, cobranças, QR code do Pix, saldo).
 *
 *   const asaas = await startAsaasMock();
 *   process.env.ASAAS_API_KEY = asaas.KEY;
 *   process.env.ASAAS_API_URL = asaas.url;
 *   asaas.pay(id)        // marca a cobrança como recebida
 *   asaas.payLast()      // idem, para a última cobrança criada
 */
export async function startAsaasMock() {
  const KEY = '$aact_hmlg_mock_key';
  const payments = new Map(); // id → cobrança como o Asaas a devolve
  const customers = new Map();
  const received = []; // corpos recebidos em POST /payments
  const customersReceived = [];
  let nextPayment = 1;
  let nextCustomer = 1;
  let rejectMessage = null;

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers.access_token !== KEY) return send(401, { errors: [{ code: 'invalid_access_token', description: 'A chave de API informada é inválida.' }] });

      const url = new URL(req.url, 'http://x');
      if (req.method === 'POST' && url.pathname === '/v3/customers') {
        const body = JSON.parse(raw);
        if (!body.cpfCnpj) return send(400, { errors: [{ code: 'invalid_object', description: 'O CPF/CNPJ é obrigatório.' }] });
        const id = `cus_mock${nextCustomer++}`;
        customers.set(id, { id, ...body });
        customersReceived.push(body);
        return send(200, { object: 'customer', id, ...body });
      }
      if (req.method === 'POST' && url.pathname === '/v3/payments') {
        if (rejectMessage) { const description = rejectMessage; rejectMessage = null; return send(400, { errors: [{ code: 'invalid_object', description }] }); }
        const body = JSON.parse(raw);
        if (!customers.has(body.customer)) return send(400, { errors: [{ code: 'invalid_customer', description: 'Cliente inválido.' }] });
        const id = `pay_mock${nextPayment++}`;
        const p = { object: 'payment', id, status: 'PENDING', deleted: false, ...body, invoiceUrl: `https://sandbox.asaas.test/i/${id}` };
        payments.set(id, p);
        received.push({ id, body });
        return send(200, p);
      }
      let m = url.pathname.match(/^\/v3\/payments\/([^/]+)\/pixQrCode$/);
      if (req.method === 'GET' && m) {
        return payments.has(m[1])
          ? send(200, { encodedImage: 'iVBORw0KGgo=', payload: `00020101021226PIX${m[1]}`, expirationDate: '2099-12-31 23:59:59' })
          : send(404, { errors: [{ code: 'invalid_object', description: 'Não encontrado.' }] });
      }
      m = url.pathname.match(/^\/v3\/payments\/([^/]+)$/);
      if (req.method === 'GET' && m) return payments.has(m[1]) ? send(200, payments.get(m[1])) : send(404, { errors: [{ code: 'invalid_object', description: 'Não encontrado.' }] });
      if (req.method === 'DELETE' && m) {
        const p = payments.get(m[1]);
        if (!p) return send(404, { errors: [] });
        p.deleted = true;
        return send(200, { deleted: true, id: m[1] });
      }
      if (req.method === 'GET' && url.pathname === '/v3/finance/balance') return send(200, { balance: 0 });
      send(404, { errors: [{ code: 'not_found', description: 'rota do mock não existe' }] });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const pay = (id, { billingType = 'PIX', value, paymentDate, status = 'RECEIVED' } = {}) => {
    const p = payments.get(id);
    p.status = status;
    p.billingType = billingType;
    if (value != null) p.value = value;
    // O Asaas informa a data no horário de Brasília.
    p.paymentDate = paymentDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    return p;
  };

  return {
    KEY,
    server,
    url: `http://127.0.0.1:${server.address().port}/v3`,
    payments,
    customers,
    received,
    customersReceived,
    pay,
    payLast: (opts) => pay([...payments.keys()].at(-1), opts),
    rejectNext: (message = 'Dados inválidos.') => { rejectMessage = message; },
    close: () => server.close(),
  };
}
