import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';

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

export default router;
