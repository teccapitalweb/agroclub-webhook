const test = require('node:test');
const assert = require('node:assert/strict');
const { esEventoV2, reenviarEventoV2, esPagoDeAgronomia } = require('../webhook-relay');

const stripe = {
  subscriptions: {
    retrieve: async (id) => ({ id, metadata: { origen: id === 'sub_v2' ? 'agroclub-mx-v2' : 'anterior' } }),
  },
};

test('distingue el checkout v2 del portal anterior', async () => {
  const base = { type: 'checkout.session.completed', data: { object: { mode: 'subscription', metadata: { origen: 'agroclub-mx-v2' } } } };
  assert.equal(await esEventoV2(base, stripe), true);
  assert.equal(await esEventoV2({ ...base, data: { object: { mode: 'subscription', metadata: {} } } }, stripe), false);
});

test('identifica únicamente el pago único de Agronomía para excluirlo del alta VIP', () => {
  assert.equal(esPagoDeAgronomia({ mode: 'payment', metadata: { origen: 'agrotec-agronomia', intento: 'intento_1' } }), true);
  assert.equal(esPagoDeAgronomia({ mode: 'payment', metadata: { origen: 'otra-marca' } }), false);
  assert.equal(esPagoDeAgronomia({ mode: 'payment' }), false);
  assert.equal(esPagoDeAgronomia({ mode: 'subscription', metadata: { origen: 'agrotec-agronomia' } }), false);
});

test('reenvía los cuatro eventos de Checkout cuando pertenecen al pago único de Agronomía', async () => {
  const events = ['completed', 'expired', 'async_payment_succeeded', 'async_payment_failed'];
  const metadata = { origen: 'agrotec-agronomia', intento: 'intento_1' };
  const evento = (nombre, object) => ({ type: 'checkout.session.' + nombre, data: { object } });
  for (const name of events) {
    assert.equal(await esEventoV2(evento(name, { mode: 'payment', metadata }), stripe), true);
    assert.equal(await esEventoV2(evento(name, { mode: 'payment', metadata: { origen: 'otra-marca' } }), stripe), false);
    assert.equal(await esEventoV2(evento(name, { mode: 'subscription', metadata }), stripe), false);
  }
});

test('reenvía únicamente los reembolsos completos de Agronomía', async () => {
  const evento = (refunded, origen) => ({ type: 'charge.refunded', data: { object: { refunded, metadata: { origen } } } });
  assert.equal(await esEventoV2(evento(true, 'agrotec-agronomia'), stripe), true);
  assert.equal(await esEventoV2(evento(false, 'agrotec-agronomia'), stripe), false);
  assert.equal(await esEventoV2(evento(true, 'otra-marca'), stripe), false);
});

test('distingue cambios de suscripción e invoices por origen', async () => {
  assert.equal(await esEventoV2({ type: 'customer.subscription.updated', data: { object: { metadata: { origen: 'agroclub-mx-v2' } } } }, stripe), true);
  assert.equal(await esEventoV2({ type: 'customer.subscription.deleted', data: { object: { metadata: {} } } }, stripe), false);
  const factura = (id) => ({ type: 'invoice.payment_failed', data: { object: { parent: { subscription_details: { subscription: id } } } } });
  assert.equal(await esEventoV2(factura('sub_v2'), stripe), true);
  assert.equal(await esEventoV2(factura('sub_anterior'), stripe), false);
});

test('reenvía el cuerpo original y la firma, y no confirma fallos', async () => {
  const body = Buffer.from('{"id":"evt_1"}');
  let recibido;
  const fetchOk = async (url, init) => { recibido = { url: url.href, init }; return { ok: true, status: 200 }; };
  await reenviarEventoV2(body, 't=123,v1=firma', 'https://agroclub-api-v2-production.up.railway.app/stripe/webhook', fetchOk);
  assert.equal(recibido.url, 'https://agroclub-api-v2-production.up.railway.app/stripe/webhook');
  assert.equal(recibido.init.body, body);
  assert.equal(recibido.init.headers['stripe-signature'], 't=123,v1=firma');
  await assert.rejects(reenviarEventoV2(body, 'firma', 'https://agroclub-api-v2-production.up.railway.app/stripe/webhook', async () => ({ ok: false, status: 503 })), /503/);
  await assert.rejects(reenviarEventoV2(body, 'firma', '', fetchOk), /AGROCLUB_V2_WEBHOOK_URL/);
  await assert.rejects(reenviarEventoV2(body, 'firma', 'https://otra-marca.example/stripe/webhook', fetchOk), /inválido/);
});
