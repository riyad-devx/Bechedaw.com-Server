import { createHmac, timingSafeEqual } from 'crypto';
import { Router, type Request, type Response } from 'express';
import { ObjectId, type Db } from 'mongodb';
import { getDatabase, getMongoClient } from '../../config/db';
import { env } from '../../config/env';

const router = Router();

type RequestUser = {
  id: string;
  role?: string | null;
  sellerStatus?: string | null;
};

type StripeSession = {
  id: string;
  status?: string;
  payment_status?: string;
  amount_total?: number;
  currency?: string;
  metadata?: Record<string, unknown> | null;
  payment_intent?: string | null;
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

async function releaseCheckoutLock(db: Db, listingId: ObjectId, token: string): Promise<void> {
  try {
    await db.collection('listings').updateOne(
      { _id: listingId, checkoutLock: token },
      { $unset: { checkoutLock: '', checkoutLockAt: '' } },
    );
  } catch {
    // Best-effort lock release; stale locks expire automatically.
  }
}

async function expireStripeSession(secretKey: string, sessionId: string): Promise<void> {
  try {
    await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${secretKey}` },
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // Best-effort cleanup. A Stripe session that is not paid cannot mark an order paid.
  }
}

// Atomically records a verified Stripe payment and transitions the order/listing.
// Used only after a verified Stripe webhook signature or a direct server-side
// Stripe API lookup with the secret key.
async function fulfillPaidOrder(db: Db, payment: Record<string, any>, session: StripeSession): Promise<void> {
  if (payment.status === 'refunded') return;
  if (!(payment.orderId instanceof ObjectId)) return;

  const order = await db.collection('orders').findOne({ _id: payment.orderId });
  if (!order) return;
  if (order.status === 'cancelled' || order.status === 'refunded') return;

  const metadata = session.metadata ?? {};
  if (metadata.orderId !== undefined && String(metadata.orderId) !== order._id.toString()) return;
  if (metadata.listingId !== undefined && String(metadata.listingId) !== String(order.listingId)) return;

  const now = new Date();
  const paymentUpdate = await db.collection('payments').updateOne(
    { _id: payment._id, status: { $in: ['pending', 'failed'] } },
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
  if (paymentUpdate.matchedCount === 0) {
    const freshPayment = await db.collection('payments').findOne({ _id: payment._id });
    if (!freshPayment || freshPayment.status !== 'paid') return;
  }

  if (ObjectId.isValid(order.listingId) && order.paymentStatus !== 'paid') {
    const listingId = new ObjectId(String(order.listingId));
    await db.collection('listings').updateOne(
      { _id: listingId, status: { $in: ['approved', 'active', 'sold'] } },
      {
        $set: { status: 'sold', updatedAt: now },
        $unset: { checkoutLock: '', checkoutLockAt: '' },
      },
    );
  }

  await db.collection('orders').updateOne(
    { _id: order._id, status: { $nin: ['cancelled', 'refunded'] } },
    [
      {
        $set: {
          paymentStatus: 'paid',
          status: {
            $cond: [{ $eq: ['$status', 'pending'] }, 'confirmed', '$status'],
          },
          updatedAt: now,
        },
      },
    ],
  );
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

    const { listingId, shippingAddress, fullName, phone } = req.body as {
      listingId?: string;
      shippingAddress?: string;
      fullName?: string;
      phone?: string;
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
    const listingObjectId = new ObjectId(listingId);
    const buyer = await db.collection('users').findOne({ _id: buyerObjectId });
    if (!buyer) return res.status(401).json({ success: false, message: 'Account not found' });
    if (buyer.isBanned) return res.status(403).json({ success: false, message: 'Account is suspended' });
    const buyerEmail = typeof buyer.email === 'string' ? buyer.email.trim().toLowerCase() : '';
    if (!buyerEmail) {
      return res.status(409).json({ success: false, message: 'Your account email is required to start checkout' });
    }

    const orderId = new ObjectId();
    const lockToken = orderId.toString();
    const staleBefore = new Date(Date.now() - 5 * 60 * 1000);
    let lockHeld = false;

    try {
      const listing = await db.collection('listings').findOneAndUpdate(
        {
          _id: listingObjectId,
          status: { $in: ['approved', 'active'] },
          $or: [
            { checkoutLock: { $exists: false } },
            { checkoutLock: null },
            { checkoutLockAt: { $lt: staleBefore } },
          ],
        },
        { $set: { checkoutLock: lockToken, checkoutLockAt: new Date() } },
        { returnDocument: 'after' },
      );
      if (!listing) {
        return res.status(409).json({
          success: false,
          message: 'This listing is not available for purchase or another checkout is in progress',
        });
      }
      lockHeld = true;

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
        listingId: listingObjectId,
        status: { $nin: ['cancelled', 'refunded'] },
      });
      if (existingOrder) {
        if (
          String(existingOrder.buyerId) === String(buyerObjectId) &&
          existingOrder.status === 'pending' &&
          existingOrder.paymentStatus !== 'paid'
        ) {
          const existingPayment = await db.collection('payments').findOne({ orderId: existingOrder._id });
          if (existingPayment && typeof existingPayment.transactionId === 'string') {
            try {
              const existingSessionResponse = await fetch(
                `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(existingPayment.transactionId)}`,
                {
                  method: 'GET',
                  headers: { Authorization: `Bearer ${secretKey}` },
                  signal: AbortSignal.timeout(10_000),
                },
              );
              if (existingSessionResponse.ok) {
                const existingSession = (await existingSessionResponse.json()) as StripeSession & {
                  url?: string;
                  customer_email?: string | null;
                };
                if (existingSession.payment_status === 'paid') {
                  await fulfillPaidOrder(db, existingPayment as Record<string, any>, existingSession);
                  return res.status(409).json({
                    success: false,
                    message: 'You already paid for this listing.',
                    data: { orderId: existingOrder._id.toString() },
                  });
                }
                const sessionEmail = typeof existingSession.customer_email === 'string'
                  ? existingSession.customer_email.trim().toLowerCase()
                  : '';
                if (existingSession.status === 'open' && existingSession.url && sessionEmail === buyerEmail) {
                  return res.status(200).json({
                    success: true,
                    data: { orderId: existingOrder._id.toString(), checkoutUrl: existingSession.url },
                  });
                }
                if (existingSession.status === 'open' && sessionEmail !== buyerEmail) {
                  await expireStripeSession(secretKey, existingSession.id);
                  const expiredAt = new Date();
                  await db.collection('payments').updateOne(
                    { _id: existingPayment._id, status: 'pending' },
                    { $set: { status: 'failed' } },
                  );
                  await db.collection('orders').updateOne(
                    { _id: existingOrder._id, status: 'pending', paymentStatus: { $ne: 'paid' } },
                    { $set: { status: 'cancelled', paymentStatus: 'failed', updatedAt: expiredAt } },
                  );
                }
                if (existingSession.status === 'expired') {
                  const expiredAt = new Date();
                  await db.collection('payments').updateOne(
                    { _id: existingPayment._id, status: 'pending' },
                    { $set: { status: 'failed' } },
                  );
                  await db.collection('orders').updateOne(
                    { _id: existingOrder._id, status: 'pending', paymentStatus: { $ne: 'paid' } },
                    { $set: { status: 'cancelled', paymentStatus: 'failed', updatedAt: expiredAt } },
                  );
                }
              }
            } catch {
              // Fall through to conflict if Stripe cannot be queried right now.
            }
          }
        }
        const stillActiveOrder = await db.collection('orders').findOne({
          _id: existingOrder._id,
          status: { $nin: ['cancelled', 'refunded'] },
        });
        if (stillActiveOrder) {
          return res.status(409).json({
            success: false,
            message: 'An order already exists for this listing',
            data: { orderId: existingOrder._id.toString() },
          });
        }
      }

      const origin = getClientOrigin();
      const currency = (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
      const unitAmount = Math.round(amount * 100);
      const form = new URLSearchParams({
        mode: 'payment',
        customer_email: buyerEmail,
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
        'metadata[buyerId]': buyerObjectId.toString(),
        success_url: `${origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/checkout/cancelled?session_id={CHECKOUT_SESSION_ID}`,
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
      const client = await getMongoClient();
      const dbSession = client.startSession();
      try {
        await dbSession.withTransaction(async () => {
          await db.collection('orders').insertOne(
            {
              _id: orderId,
              buyerId: buyerObjectId,
              sellerId: sellerObjectId,
              listingId: listingObjectId,
              amount,
              status: 'pending',
              paymentStatus: 'unpaid',
              shippingAddress: shippingAddress.trim(),
              fullName: fullName?.trim() || null,
              phone: phone?.trim() || null,
              createdAt: now,
              updatedAt: now,
            },
            { session: dbSession },
          );
          await db.collection('payments').insertOne(
            {
              orderId,
              transactionId: session.id,
              amount,
              method: 'stripe',
              status: 'pending',
              gatewayResponse: { sessionId: session.id, mode: 'payment', currency },
              createdAt: now,
            },
            { session: dbSession },
          );
        });
      } catch (error) {
        await expireStripeSession(secretKey, session.id);
        throw error;
      }

      return res.status(201).json({
        success: true,
        data: { orderId: orderId.toString(), checkoutUrl: session.url },
      });
    } finally {
      if (lockHeld) {
        await releaseCheckoutLock(db, listingObjectId, lockToken);
      }
    }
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

  const expected = createHmac('sha256', secret)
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
    const rawSession = event.data?.object;
    if (!rawSession || typeof rawSession.id !== 'string') {
      return res.json({ success: true, data: { received: true } });
    }
    const session = rawSession as unknown as StripeSession;
    const db = await getDatabase();

    if (
      (event.type === 'checkout.session.completed' && session.payment_status === 'paid') ||
      event.type === 'checkout.session.async_payment_succeeded'
    ) {
      const payment = await db.collection('payments').findOne({ transactionId: session.id });
      if (!payment) return res.json({ success: true, data: { received: true } });
      await fulfillPaidOrder(db, payment as Record<string, any>, session);
      return res.json({ success: true, data: { received: true } });
    }

    if (
      event.type === 'checkout.session.expired' ||
      event.type === 'checkout.session.async_payment_failed'
    ) {
      const payment = await db.collection('payments').findOne({ transactionId: session.id });
      const orderIdValue = payment?.orderId ?? session.metadata?.orderId;
      if (!ObjectId.isValid(String(orderIdValue))) {
        return res.json({ success: true, data: { received: true } });
      }
      const orderObjectId = new ObjectId(String(orderIdValue));
      if (payment) {
        await db.collection('payments').updateOne(
          { _id: payment._id, status: 'pending' },
          { $set: { status: 'failed' } },
        );
      }
      const order = await db.collection('orders').findOne({ _id: orderObjectId });
      if (order) {
        await db.collection('orders').updateOne(
          { _id: order._id, status: 'pending', paymentStatus: { $ne: 'paid' } },
          { $set: { status: 'cancelled', paymentStatus: 'failed', updatedAt: new Date() } },
        );
        if (ObjectId.isValid(order.listingId)) {
          await releaseCheckoutLock(db, new ObjectId(String(order.listingId)), order._id.toString());
        }
      }
    }

    return res.json({ success: true, data: { received: true } });
  } catch {
    return res.status(400).json({ success: false, message: 'Invalid payment event' });
  }
}

// GET /api/payment/checkout-session/:sessionId - verify a Stripe checkout session
router.get('/checkout-session/:sessionId', async (req, res) => {
  try {
    const secretKey = getStripeSecretKey();
    if (!secretKey) {
      return res.status(503).json({ success: false, message: 'Online payment is not configured yet.' });
    }

    const { sessionId } = req.params;
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'Session ID is required' });
    }

    const db = await getDatabase();
    const payment = await db.collection('payments').findOne({ transactionId: sessionId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Checkout session not found' });
    }
    if (!(payment.orderId instanceof ObjectId)) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    const order = await db.collection('orders').findOne({ _id: payment.orderId });
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    if (req.user?.role !== 'admin' && String(order.buyerId) !== req.user?.id) {
      return res.status(403).json({ success: false, message: 'You are not authorized to view this checkout session' });
    }

    const stripeResponse = await fetch(
      `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${secretKey}` },
        signal: AbortSignal.timeout(15_000),
      },
    );

    if (!stripeResponse.ok) {
      return res.status(404).json({ success: false, message: 'Checkout session not found' });
    }

    const session = (await stripeResponse.json()) as StripeSession;
    const metadata = session.metadata ?? {};
    if (
      metadata.orderId !== undefined &&
      String(metadata.orderId) !== order._id.toString()
    ) {
      return res.status(409).json({ success: false, message: 'Checkout session does not match this order' });
    }

    if (session.payment_status === 'paid') {
      await fulfillPaidOrder(db, payment as Record<string, any>, session);
    }

    const freshPayment = await db.collection('payments').findOne({ _id: payment._id });
    const freshOrder = await db.collection('orders').findOne({ _id: order._id });
    const listing = ObjectId.isValid(order.listingId)
      ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
      : null;

    const orderData = freshOrder
      ? {
          id: freshOrder._id.toString(),
          status: freshOrder.status,
          paymentStatus: freshOrder.paymentStatus,
          amount: freshOrder.amount,
          listingId: freshOrder.listingId ? String(freshOrder.listingId) : undefined,
          shippingAddress: freshOrder.shippingAddress,
          createdAt: freshOrder.createdAt,
        }
      : null;

    const isPaid = session.payment_status === 'paid';
    const isVerified = isPaid && freshPayment?.status === 'paid' && freshOrder?.paymentStatus === 'paid';

    return res.json({
      success: true,
      data: {
        sessionId: session.id,
        transactionId: freshPayment?.transactionId ?? session.id,
        sessionStatus: session.status,
        paymentStatus: session.payment_status || 'unpaid',
        amountTotal: session.amount_total,
        currency: session.currency,
        order: orderData,
        orderStatus: freshOrder?.status ?? 'unknown',
        listingStatus: listing?.status ?? null,
        isPaid,
        isVerified,
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
