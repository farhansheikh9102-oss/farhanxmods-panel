require('dotenv').config();
const express = require('express'), mongoose = require('mongoose'), jwt = require('jsonwebtoken');
const crypto = require('crypto'), path = require('path'), gw = require('./gateway');
const app = express();

const Product = mongoose.model('Product', new mongoose.Schema({
  name: String, description: String, price: Number, active: { type: Boolean, default: true }, keys: [String] }));
const Order = mongoose.model('Order', new mongoose.Schema({
  orderId: { type: String, unique: true }, gatewayOrderId: String, product: mongoose.Types.ObjectId,
  productName: String, amount: Number, email: String, key: String, utr: String,
  status: { type: String, default: 'pending' }, createdAt: { type: Date, default: Date.now } }));

// Webhook needs the raw body for signature check, so it is registered before express.json()
app.post('/api/webhook/famgateway', express.raw({ type: '*/*' }), async (req, res) => {
  if (!gw.verifyWebhook(req.body, req.headers['x-famgateway-signature'])) return res.sendStatus(401);
  try {
    const { order_id } = JSON.parse(req.body.toString());
    const o = await Order.findOne({ gatewayOrderId: order_id });
    if (o) await fulfill(o);
    res.sendStatus(200);
  } catch (e) { res.sendStatus(500); }
});
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Always re-verify with the gateway (amount + status) before delivering. Delivers exactly once.
async function fulfill(o) {
  if (o.status === 'paid') return o;
  const s = await gw.getStatus(o.gatewayOrderId);
  if (!s.paid || s.amount < o.amount) return o;
  const claimed = await Order.findOneAndUpdate({ _id: o._id, status: 'pending' }, { status: 'processing' });
  if (!claimed) return Order.findById(o._id);
  const p = await Product.findOneAndUpdate({ _id: o.product, 'keys.0': { $exists: true } }, { $pop: { keys: -1 } });
  if (!p) return Order.findByIdAndUpdate(o._id, { status: 'paid_no_stock', utr: s.utr }, { new: true });
  return Order.findByIdAndUpdate(o._id, { status: 'paid', key: p.keys[0], utr: s.utr }, { new: true });
}

// ---- Public API ----
app.get('/api/products', async (_q, r) => {
  const ps = await Product.find({ active: true });
  r.json(ps.map(p => ({ id: p._id, name: p.name, description: p.description, price: p.price, stock: p.keys.length })));
});
app.post('/api/orders', async (q, r) => {
  try {
    const { productId, email } = q.body;
    const p = await Product.findOne({ _id: productId, active: true });
    if (!p || !/^\S+@\S+\.\S+$/.test(email || '')) return r.status(400).json({ error: 'Invalid product or email' });
    if (!p.keys.length) return r.status(409).json({ error: 'Out of stock' });
    const orderId = crypto.randomBytes(12).toString('hex');
    const g = await gw.createOrder({ amount: p.price, email,
      redirectUrl: `${process.env.BASE_URL}/?order=${orderId}`, webhookUrl: `${process.env.BASE_URL}/api/webhook/famgateway` });
    await Order.create({ orderId, gatewayOrderId: g.gatewayOrderId, product: p._id, productName: p.name, amount: p.price, email });
    r.json({ orderId, checkoutUrl: g.checkoutUrl });
  } catch (e) { r.status(500).json({ error: 'Could not create order' }); }
});
app.get('/api/orders/:id', async (q, r) => {
  let o = await Order.findOne({ orderId: q.params.id });
  if (!o) return r.sendStatus(404);
  if (o.status === 'pending') o = await fulfill(o);
  r.json({ status: o.status, productName: o.productName, key: o.status === 'paid' ? o.key : undefined });
});

// ---- Admin API ----
app.post('/api/admin/login', (q, r) => {
  const { username, password } = q.body;
  if (username === process.env.ADMIN_USER && password === process.env.ADMIN_PASS)
    return r.json({ token: jwt.sign({ admin: true }, process.env.JWT_SECRET, { expiresIn: '12h' }) });
  r.status(401).json({ error: 'Wrong username or password' });
});
const auth = (q, r, n) => {
  try { jwt.verify((q.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET); n(); }
  catch { r.sendStatus(401); }
};
app.get('/api/admin/products', auth, async (_q, r) =>
  r.json((await Product.find()).map(p => ({ ...p.toObject(), keys: undefined, stock: p.keys.length }))));
app.post('/api/admin/products', auth, async (q, r) => {
  const { name, description, price } = q.body;
  r.json(await Product.create({ name, description, price: Number(price) }));
});
app.put('/api/admin/products/:id', auth, async (q, r) => {
  const { name, description, price, active } = q.body;
  r.json(await Product.findByIdAndUpdate(q.params.id, { name, description, price: Number(price), active }, { new: true }));
});
app.delete('/api/admin/products/:id', auth, async (q, r) => { await Product.findByIdAndDelete(q.params.id); r.sendStatus(204); });
app.post('/api/admin/products/:id/keys', auth, async (q, r) => {   // body: { keys: "one key per line" }
  const keys = String(q.body.keys || '').split('\n').map(s => s.trim()).filter(Boolean);
  const p = await Product.findByIdAndUpdate(q.params.id, { $push: { keys: { $each: keys } } }, { new: true });
  r.json({ added: keys.length, stock: p.keys.length });
});
app.get('/api/admin/orders', auth, async (_q, r) => r.json(await Order.find().sort({ createdAt: -1 }).limit(200)));
require('./reseller')(app);
mongoose.connect(process.env.MONGO_URI).then(() =>
  app.listen(process.env.PORT || 3000, () => console.log('Running')));
