const mongoose = require('mongoose'), crypto = require('crypto'), jwt = require('jsonwebtoken');
module.exports = app => {
  const Product = mongoose.model('Product'), Order = mongoose.model('Order');
  const Reseller = mongoose.model('Reseller', new mongoose.Schema({
    name: String, keyHash: { type: String, unique: true }, keyHint: String,
    balance: { type: Number, default: 0 }, sales: { type: Number, default: 0 },
    active: { type: Boolean, default: true }, createdAt: { type: Date, default: Date.now } }));
  const sha = s => crypto.createHash('sha256').update(s).digest('hex');
  const admin = (q, r, n) => { try { jwt.verify((q.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET); n(); } catch { r.sendStatus(401); } };
  const rs = async (q, r, n) => {
    const k = q.headers['x-api-key'];
    if (!k) return r.status(401).json({ error: 'Missing x-api-key header' });
    const u = await Reseller.findOne({ keyHash: sha(k), active: true });
    if (!u) return r.status(401).json({ error: 'Invalid or disabled API key' });
    q.rs = u; n();
  };

  // ---- Reseller API (x-api-key) ----
  app.get('/api/v1/balance', rs, (q, r) => r.json({ name: q.rs.name, balance: q.rs.balance }));
  app.get('/api/v1/products', rs, async (_q, r) => {
    const ps = await Product.find({ active: true });
    r.json(ps.map(p => ({ id: p._id, name: p.name, description: p.description, price: p.price, stock: p.keys.length })));
  });
  app.post('/api/v1/buy', rs, async (q, r) => {
    try {
      const p = await Product.findOne({ _id: q.body.productId, active: true });
      if (!p) return r.status(404).json({ error: 'Product not found' });
      const u = await Reseller.findOneAndUpdate({ _id: q.rs._id, balance: { $gte: p.price } }, { $inc: { balance: -p.price, sales: 1 } });
      if (!u) return r.status(402).json({ error: 'Insufficient balance' });
      const got = await Product.findOneAndUpdate({ _id: p._id, 'keys.0': { $exists: true } }, { $pop: { keys: -1 } });
      if (!got) { await Reseller.updateOne({ _id: u._id }, { $inc: { balance: p.price, sales: -1 } }); return r.status(409).json({ error: 'Out of stock' }); }
      const key = got.keys[0];
      await Order.create({ orderId: crypto.randomBytes(12).toString('hex'), product: p._id, productName: p.name,
        amount: p.price, email: 'reseller:' + u.name, key, status: 'paid' });
      r.json({ success: true, key, product: p.name, price: p.price, balance: u.balance - p.price });
    } catch (e) { r.status(500).json({ error: 'Server error' }); }
  });

  // ---- Admin (JWT) ----
  app.get('/api/admin/resellers', admin, async (_q, r) => r.json(await Reseller.find().sort({ createdAt: -1 }).select('-keyHash')));
  app.post('/api/admin/resellers', admin, async (q, r) => {
    const apiKey = 'fxm_' + crypto.randomBytes(20).toString('hex');
    const u = await Reseller.create({ name: q.body.name, keyHash: sha(apiKey), keyHint: apiKey.slice(0, 8) + '…', balance: Number(q.body.balance) || 0 });
    r.json({ id: u._id, name: u.name, apiKey });   // shown only once
  });
  app.put('/api/admin/resellers/:id', admin, async (q, r) => {
    const upd = {};
    if (q.body.active !== undefined) upd.$set = { active: !!q.body.active };
    if (q.body.addBalance) upd.$inc = { balance: Number(q.body.addBalance) };
    r.json(await Reseller.findByIdAndUpdate(q.params.id, upd, { new: true }).select('-keyHash'));
  });
  app.delete('/api/admin/resellers/:id', admin, async (q, r) => { await Reseller.findByIdAndDelete(q.params.id); r.sendStatus(204); });
};
