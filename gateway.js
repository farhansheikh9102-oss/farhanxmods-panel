// FamGateway adapter. Only this file talks to the gateway.
// TODO: match the endpoint paths/fields below with the docs in your famgateway.in dashboard.
const crypto = require('crypto');
const BASE = 'https://famgateway.in';
const H = () => ({ 'Content-Type': 'application/json', 'X-API-Key': process.env.FAMGATEWAY_API_KEY });

async function createOrder({ amount, email, redirectUrl, webhookUrl }) {
  const r = await fetch(`${BASE}/api/create-order`, { method: 'POST', headers: H(),
    body: JSON.stringify({ amount, customer_email: email, redirect_url: redirectUrl, webhook_url: webhookUrl }) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.message || 'gateway error');
  return { gatewayOrderId: d.order_id, checkoutUrl: d.checkout_url };
}

async function getStatus(gatewayOrderId) {
  const r = await fetch(`${BASE}/api/order-status/${encodeURIComponent(gatewayOrderId)}`, { headers: H() });
  const d = await r.json();
  return { paid: d.status === 'success', amount: Number(d.amount), utr: d.utr || null };
}

function verifyWebhook(rawBody, signature) {
  const sec = process.env.FAMGATEWAY_WEBHOOK_SECRET || '';
  const mac = crypto.createHmac('sha256', sec).update(rawBody).digest('hex');
  const a = Buffer.from(mac), b = Buffer.from(String(signature || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
module.exports = { createOrder, getStatus, verifyWebhook };
