import { createHmac, timingSafeEqual } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { env } from '../../config/env';

const router = Router();

type RequestUser = {
  id: string;
  role?: string | null;
  sellerStatus?: string | null;
};

function canAccessOrderPayment(
  user: RequestUser | undefined,
  order: Record<string, unknown>,
): boolean {
  if (!user?.id) return false;
  if (user.role === 'admin') return true;
  if (order.buyerId && String(order.buyerId) === user.id) return true;
  if (
    user.role === 'seller' &&
    user.sellerStatus === 'approved' &&
    order.sellerId &&
    String(order.sellerId) === user.id
  ) {
    return true;
  }
  return false;
}

// GET /api/payment/:id - payment owner (buyer), involved approved seller, or admin
router.get('/:id', async (req, res) => {
  try {
    const { id: paymentId } = req.params;
    if (!ObjectId.isValid(paymentId)) {
      return res.status(400).json({ success: false, message: 'Invalid payment id' });
    }
    const db = await getDatabase();
    const paymentObjectId = new ObjectId(paymentId);
    const payment = await db.collection('payments').findOne({
      $or: [{ _id: paymentObjectId }, { id: paymentObjectId }],
    });
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });

    if (req.user?.role !== 'admin') {
      const orderId = payment.orderId;
      if (!orderId || !ObjectId.isValid(String(orderId))) {
        return res
          .status(403)
          .json({ success: false, message: 'You are not authorized to access this payment' });
      }
      const order = await db
        .collection('orders')
        .findOne({ _id: new ObjectId(String(orderId)) });
      if (!order || !canAccessOrderPayment(req.user, order)) {
        return res
          .status(403)
          .json({ success: false, message: 'You are not authorized to access this payment' });
      }
    }
    return res.json({ success: true, data: { payment } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/payment/order/:orderId - payment owner (buyer), involved approved seller, or admin
router.get('/order/:orderId', async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid order id' });
    }
    const db = await getDatabase();
    const orderObjectId = new ObjectId(orderId);
    const order = await db.collection('orders').findOne({ _id: orderObjectId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (!canAccessOrderPayment(req.user, order)) {
      return res
        .status(403)
        .json({ success: false, message: 'You are not authorized to access this payment' });
    }
    const payment = await db.collection('payments').findOne({ orderId: orderObjectId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment not found for this order' });
    }
    return res.json({ success: true, data: { payment } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

function getStripeSecretKey(): string | null {
  const value = process.env.STRIPE_SECRET_KEY;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function getClientOrigin(): string {
  if (env.betterAuthUrl) return env.betterAuthUrl.replace(/\/$/, '');
  return 'http://localhost:3000';
}

// POST /api/payment/checkout - authenticated buyer, server-calculated amount
router.post('/checkout', async (req, res) => {
  try {
    const secretKey = getStripeSecretKey();
    if (!secretKey) {
      return res.status(503).json({ success: false, message: 'Online payment is not configured yet.' });
    }

    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (req.user?.role === 'admin') {
      return res.status(403).json({ success: false, message: 'Admin accounts cannot place buyer orders' });
    }

    const { listingId, shippingAddress } = req.body as {
      listingId?: unknown;
      shippingAddress?: unknown;
    };
    if (typeof listingId !== 'string' || !ObjectId.isValid(listingId)) {
      return res.status(400).json({ success: false, message: 'Valid listing id is required' });
    }
    if (
      typeof shippingAddress !== 'string' ||
      shippingAddress.trim().length < 5 ||
      shippingAddress.trim().length > 500
    ) {
      return res.status(400).json({
        success: false,
        message: 'Shipping address must be between 5 and 500 characters',
      });
    }

    const db = await getDatabase();
    const buyerObjectId = new ObjectId(userId);
    const listingObjectId = new ObjectId(String(listingId));
    const buyer = await db.collection('users').findOne({ _id: buyerObjectId });
    if (!buyer) return res.status(401).json({ success: false, message: 'Account not found' });
    if (buyer.isBanned) return res.status(403).json({ success: false, message: 'Account is suspended' });

    const listing = await db.collection('listings').findOne({ _id: listingObjectId });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });
    if (listing.status !== 'approved' && listing.status !== 'active') {
      return res.status(409).json({ success: false, message: 'This listing is not available for purchase' });
    }
    if (!ObjectId.isValid(listing.sellerId)) {
      return res.status(409).json({ success: false, message: 'Listing seller is unavailable' });
    }
    const sellerObjectId = new ObjectId(String(listing.sellerId));
    if (String(sellerObjectId) === String(buyerObjectId)) {
      return res.status(400).json({ success: false, message: 'You cannot purchase your own listing' });
    }
    const seller = await db.collection('users').findOne({ _id: sellerObjectId });
    if (!seller || seller.role !== 'seller' || seller.sellerStatus !== 'approved' || seller.isBanned) {
      return res.status(409).json({ success: false, message: 'Listing seller is not approved' });
    }

    const amount = Number(listing.price);
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(409).json({ success: false, message: 'Listing price is unavailable' });
    }

    const existingOrder = await db.collection('orders').findOne({
      buyerId: buyerObjectId,
      listingId: listingObjectId,
      status: { $nin: ['cancelled', 'refunded'] },
    });
    if (existingOrder) {
      return res.status(409).json({
        success: false,
        message: 'An order already exists for this listing',
        data: { orderId: existingOrder._id.toString() },
      });
    }

    const orderId = new ObjectId();
    const origin = getClientOrigin();
    const currency = (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
    const unitAmount = Math.round(amount * 100);
    const form = new URLSearchParams({
      mode: 'payment',
      'payment_method_types[0]': 'card',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': currency,
      'line_items[0][price_data][unit_amount]': String(unitAmount),
      'line_items[0][price_data][product_data][name]': String(listing.title || 'Marketplace listing').slice(0, 120),
      'line_items[0][price_data][product_data][description]': String(listing.description || '')
        .trim()
        .slice(0, 300),
      client_reference_id: orderId.toString(),
      'metadata[orderId]': orderId.toString(),
      'metadata[listingId]': listingObjectId.toString(),
      success_url: `${origin}/dashboard/user/orders/${orderId.toString()}?checkout=success`,
      cancel_url: `${origin}/listing/${listingObjectId.toString()}?checkout=cancelled`,
    });

    const stripeResponse = await fetch('https://api.stripe.com/v1/checkout/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const session = (await stripeResponse.json()) as {
      id?: string;
      url?: string;
      error?: { message?: string };
    };
    if (!stripeResponse.ok || !session.id || !session.url) {
      return res.status(502).json({
        success: false,
        message: session.error?.message || 'Could not start payment session',
      });
    }

    const now = new Date();
    await db.collection('orders').insertOne({
      _id: orderId,
      buyerId: buyerObjectId,
      sellerId: sellerObjectId,
      listingId: listingObjectId,
      amount,
      status: 'pending',
      paymentStatus: 'unpaid',
      shippingAddress: shippingAddress.trim(),
      createdAt: now,
      updatedAt: now,
    });

    await db.collection('payments').insertOne({
      orderId,
      transactionId: session.id,
      amount,
      method: 'stripe',
      status: 'pending',
      gatewayResponse: { sessionId: session.id, mode: 'payment', currency },
      createdAt: now,
    });

    return res.status(201).json({
      success: true,
      data: { orderId: orderId.toString(), checkoutUrl: session.url },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

function verifyStripeSignature(
  payload: Buffer,
  signatureHeader: string,
  secret: string,
): boolean {
  const parts = signatureHeader.split(',').map((part) => part.trim());
  const timestamp = parts.find((part) => part.startsWith('t='))?.slice(2);
  const signatures = parts
    .filter((part) => part.startsWith('v1='))
    .map((part) => part.slice(3));
  if (!timestamp || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;

  const expected = createHmac('sha1', secret)
    .update(`${timestamp}.${payload.toString('utf8')}`)
    .digest('hex');
  const expectedBuffer = Buffer.from(expected, 'utf8');
  return signatures.some((candidate) => {
    const candidateBuffer = Buffer.from(candidate, 'utf8');
    return (
      candidateBuffer.length === expectedBuffer.length &&
      timingSafeEqual(candidateBuffer, expectedBuffer)
    );
  });
}

export async function paymentWebhook(req: Request, res: Response) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ success: false, message: 'Webhook is not configured' });

  const signature = req.header('stripe-signature');
  const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
  if (!signature || !verifyStripeSignature(payload, signature, secret)) {
    return res.status(400).json({ success: false, message: 'Invalid payment signature' });
  }

  try {
    const event = JSON.parse(payload.toString('utf8')) as {
      type?: string;
      data?: { object?: Record<string, unknown> };
    };
    const session = event.data?.object;
    if (!session || typeof session.id !== 'string' || typeof session.metadata !== 'object' || !session.metadata) {
      return res.json({ success: true, data: { received: true } });
    }
    const metadata = session.metadata as Record<string, unknown>;
    const orderIdValue = metadata.orderId;

    const db = await getDatabase();
    if (event.type === 'checkout.session.completed' && session.payment_status === 'paid') {
      const payment = await db.collection('payments').findOne({ transactionId: session.id });
      if (!payment) return res.status(404).json({ success: false, message: 'Payment record not found' });
      if (payment.status === 'paid') return res.json({ success: true, data: { received: true } });

      const orderObjectId = payment.orderId;
      const now = new Date();
      await db.collection('payments').updateOne(
        { _id: payment._id, status: { $ne: 'paid' } },
        {
          $set: {
            status: 'paid',
            gatewayResponse: {
              ...(payment.gatewayResponse || {}),
              paymentIntentId: session.payment_intent ?? null,
              paidAt: now.toISOString(),
            },
          },
        },
      );
      await db.collection('orders').updateOne(
        { _id: orderObjectId, paymentStatus: { $ne: 'paid' } },
        { $set: { paymentStatus: 'paid', status: 'confirmed', updatedAt: now } },
      );
      const order = await db.collection('orders').findOne({ _id: orderObjectId });
      if (order?.listingId && ObjectId.isValid(String(order.listingId))) {
        await db.collection('listings').updateOne(
          { _id: new ObjectId(String(order.listingId)) },
          { $set: { status: 'sold', updatedAt: now } },
        );
      }
      return res.json({ success: true, data: { received: true } });
    }

    if (
      event.type === 'checkout.session.expired' ||
      event.type === 'checkout.session.async_payment_failed'
    ) {
      await db.collection('payments').updateOne(
        { transactionId: session.id, status: 'pending' },
        { $set: { status: 'failed' } },
      );
      if (ObjectId.isValid(String(orderIdValue))) {
        await db.collection('orders').updateOne(
          { _id: new ObjectId(String(orderIdValue)), paymentStatus: 'unpaid' },
          { $set: { paymentStatus: 'failed', updatedAt: new Date() } },
        );
      }
    }

    return res.json({ success: true, data: { received: true } });
  } catch {
    return res.status(400).json({ success: false, message: 'Invalid payment event' });
  }
}

export default router;
