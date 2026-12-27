import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireApprovedSeller } from '../../middleware/auth';

const router = Router();

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'refunded'] as const;
type OrderStatus = (typeof ORDER_STATUSES)[number];

// Fulfillment transitions an owning approved seller may perform.
// Admin users may transition to any other valid status.
const SELLER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [],
  cancelled: [],
  refunded: [],
};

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

// Seller-only: returns only the authenticated seller's own orders.
router.get('/seller', requireApprovedSeller, async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: sellerId } = req.user as { id: string };
    if (!sellerId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ObjectId.isValid(sellerId)) return res.status(401).json({ success: false, message: 'Invalid account id' });
    // Schema stores sellerId as ObjectId; scoping to req.user.id enforces ownership.
    const orders = await db.collection('orders')
      .find({ sellerId: new ObjectId(sellerId) })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    const ordersWithListing = await Promise.all(
      orders.map(async (order) => {
        const listing = ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(order.listingId as string) })
          : null;
        return {
          ...order,
          listingTitle: listing?.title ?? 'Untitled',
          listingPrice: listing?.price ?? 0,
        };
      })
    );
    return res.json({ success: true, data: { orders: ordersWithListing } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/buyer', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: buyerId } = req.user as { id: string };
    if (!buyerId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ObjectId.isValid(buyerId)) return res.status(401).json({ success: false, message: 'Invalid account id' });
    // Schema stores buyerId as ObjectId; scoping to req.user.id enforces ownership.
    const orders = await db.collection('orders')
      .find({ buyerId: new ObjectId(buyerId) })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();
    const ordersWithDetails = await Promise.all(
      orders.map(async (order) => {
        const listing = ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(order.listingId as string) })
          : null;
        const payment = await db.collection('payments').findOne({ orderId: order._id });
        return {
          ...order,
          listingTitle: listing?.title ?? 'Untitled',
          listingPrice: listing?.price ?? 0,
          paymentStatus: payment?.status ?? 'pending',
        };
      })
    );
    return res.json({ success: true, data: { orders: ordersWithDetails } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/order/:id/payment - payment owner (buyer), involved approved seller, or admin
router.get('/:id/payment', async (req, res) => {
  try {
    const { id: orderId } = req.params;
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
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });
    return res.json({ success: true, data: { payment } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/order/:id/status - authorized Admin or owning approved seller only
router.patch('/:id/status', async (req, res) => {
  try {
    const user = req.user;
    if (!user?.id) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    const { id: orderId } = req.params;
    if (!ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid order id' });
    }
    const { status } = req.body as { status?: unknown };
    if (typeof status !== 'string' || !ORDER_STATUSES.includes(status as OrderStatus)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }
    const nextStatus = status as OrderStatus;

    const db = await getDatabase();
    const order = await db.collection('orders').findOne({ _id: new ObjectId(orderId) });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const isAdmin = user.role === 'admin';
    const isOwningApprovedSeller =
      user.role === 'seller' &&
      user.sellerStatus === 'approved' &&
      String(order.sellerId) === user.id;
    if (!isAdmin && !isOwningApprovedSeller) {
      return res
        .status(403)
        .json({ success: false, message: 'You are not authorized to update this order status' });
    }

    const currentStatus = order.status as OrderStatus;
    if (nextStatus === currentStatus) {
      return res.status(400).json({ success: false, message: `Order is already ${currentStatus}` });
    }
    const allowedStatuses = isAdmin
      ? ORDER_STATUSES.filter((candidate) => candidate !== currentStatus)
      : (SELLER_STATUS_TRANSITIONS[currentStatus] ?? []);
    if (!allowedStatuses.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: `Order status cannot change from ${String(order.status)} to ${nextStatus}`,
      });
    }

    const result = await db.collection('orders').updateOne(
      { _id: order._id, status: order.status },
      { $set: { status: nextStatus, updatedAt: new Date() } },
    );
    if (result.matchedCount === 0) {
      return res
        .status(409)
        .json({ success: false, message: 'Order status changed by another request. Please retry.' });
    }
    const updatedOrder = await db.collection('orders').findOne({ _id: order._id });
    return res.json({ success: true, data: { order: updatedOrder } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
