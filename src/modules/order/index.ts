import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireApprovedSeller } from '../../middleware/auth';

const router = Router();

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'refunded'] as const;
type OrderStatus = (typeof ORDER_STATUSES)[number];

// Fulfillment transitions an owning approved seller may perform.
// Sellers can only cancel an unpaid pending order or ship a paid confirmed
// order. Marking an order delivered is reserved for the buyer.
const SELLER_STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ['cancelled'],
  confirmed: ['shipped'],
  shipped: [],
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

// Seller-only: MongoDB aggregation pipeline analytics for the authenticated seller.
router.get('/seller/analytics', requireApprovedSeller, async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: sellerId } = req.user as { id: string };
    if (!sellerId || !ObjectId.isValid(sellerId)) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    const sellerObjectId = new ObjectId(sellerId);

    const [listingCounts, orderStats, monthlyRevenue] = await Promise.all([
      db.collection('listings').aggregate([
        { $match: { sellerId: sellerObjectId } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $project: { _id: 0, status: '$_id', count: 1 } },
      ]).toArray(),
      db.collection('orders').aggregate([
        { $match: { sellerId: sellerObjectId } },
        {
          $group: {
            _id: null,
            totalOrders: { $sum: 1 },
            totalRevenue: {
              $sum: {
                $cond: [
                  { $eq: ['$paymentStatus', 'paid'] },
                  { $ifNull: ['$amount', 0] },
                  0,
                ],
              },
            },
            pendingShipments: {
              $sum: {
                $cond: [
                  {
                    $and: [
                      { $eq: ['$status', 'confirmed'] },
                      { $eq: ['$paymentStatus', 'paid'] },
                    ],
                  },
                  1,
                  0,
                ],
              },
            },
          },
        },
        { $project: { _id: 0, totalOrders: 1, totalRevenue: 1, pendingShipments: 1 } },
      ]).toArray(),
      db.collection('orders').aggregate([
        { $match: { sellerId: sellerObjectId, paymentStatus: 'paid', createdAt: { $type: 'date' } } },
        {
          $group: {
            _id: { $dateTrunc: { date: '$createdAt', unit: 'month' } },
            revenue: { $sum: { $ifNull: ['$amount', 0] } },
            orders: { $sum: 1 },
          },
        },
        { $sort: { month: 1 } },
        { $project: { _id: 0, month: { $dateToString: { format: '%Y-%m', date: '$_id' } }, revenue: 1, orders: 1 } },
      ]).toArray(),
    ]);

    const byStatus = new Map<string, number>();
    let totalListings = 0;
    for (const row of listingCounts) {
      const count = Number(row.count) || 0;
      byStatus.set(String(row.status), count);
      totalListings += count;
    }

    const orderSummary = orderStats[0] as
      | { totalOrders?: number; totalRevenue?: number; pendingShipments?: number }
      | undefined;

    return res.json({
      success: true,
      data: {
        analytics: {
          totalListings,
          activeListings: (byStatus.get('approved') ?? 0) + (byStatus.get('active') ?? 0),
          pendingListings: byStatus.get('pending') ?? 0,
          rejectedListings: byStatus.get('rejected') ?? 0,
          soldListings: byStatus.get('sold') ?? 0,
          totalOrders: orderSummary?.totalOrders ?? 0,
          totalRevenue: orderSummary?.totalRevenue ?? 0,
          pendingShipments: orderSummary?.pendingShipments ?? 0,
          monthlyRevenue,
        },
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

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
      .limit(100)
      .toArray();
    const ordersWithListing = await Promise.all(
      orders.map(async (order) => {
        const listing = ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
          : null;
        const buyer = ObjectId.isValid(order.buyerId)
          ? await db.collection('users').findOne({ _id: new ObjectId(String(order.buyerId)) })
          : null;
        const payment = await db.collection('payments').findOne({ orderId: order._id });
        return {
          ...order,
          id: order._id.toString(),
          listingTitle: listing?.title ?? 'Untitled',
          listingPrice: listing?.price ?? 0,
          buyerName: buyer?.name ?? null,
          paymentStatus: order.paymentStatus ?? payment?.status ?? 'unpaid',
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
      .limit(100)
      .toArray();
    const ordersWithDetails = await Promise.all(
      orders.map(async (order) => {
        const listing = ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
          : null;
        const payment = await db.collection('payments').findOne({ orderId: order._id });
        return {
          ...order,
          id: order._id.toString(),
          listingTitle: listing?.title ?? 'Untitled',
          listingPrice: listing?.price ?? 0,
          paymentStatus: order.paymentStatus ?? payment?.status ?? 'pending',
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
        message: nextStatus === 'delivered'
          ? 'Only the buyer can mark an order as delivered'
          : `Order status cannot change from ${String(order.status)} to ${nextStatus}`,
      });
    }

    // Refunds must go through the admin refund endpoint (Stripe-verified) to
    // keep order status, payment status, and payment records consistent.
    if (nextStatus === 'refunded') {
      return res.status(409).json({
        success: false,
        message: 'Use the admin refund endpoint to refund a paid order',
      });
    }

    if (!isAdmin) {
      const payment = await db.collection('payments').findOne({ orderId: order._id });
      const isPaid = order.paymentStatus === 'paid' || payment?.status === 'paid';
      if (nextStatus === 'cancelled' && isPaid) {
        return res.status(400).json({
          success: false,
          message: 'Paid orders cannot be cancelled by the seller; contact an admin for a refund',
        });
      }
      if (nextStatus === 'shipped' && !isPaid) {
        return res.status(400).json({
          success: false,
          message: 'Payment must be verified before the order can be shipped',
        });
      }
    }

    // Keep order.status and order.paymentStatus consistent: a delivered order
    // must be paid. Seller/buyer flows already enforce this; here we make the
    // admin path consistent too.
    const updateFields: Record<string, unknown> = { status: nextStatus, updatedAt: new Date() };
    if (nextStatus === 'delivered') {
      updateFields.paymentStatus = 'paid';
    }

    const result = await db.collection('orders').updateOne(
      { _id: order._id, status: order.status },
      { $set: updateFields }
    );
    if (result.matchedCount === 0) {
      return res
        .status(409)
        .json({ success: false, message: 'Order status changed by another request. Please retry.' });
    }
    const updatedOrder = await db.collection('orders').findOne({ _id: order._id });
    return res.json({ success: true, data: { order: updatedOrder } });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Failed to update order status' });
  }
});

export default router;
