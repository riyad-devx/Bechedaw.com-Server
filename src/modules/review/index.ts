import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';

const router = Router();

router.get('/', (_req, res) => {
  res.json({ success: true, data: { module: 'review' } });
});

router.post('/', async (req, res) => {
  try {
    const userId = req.user?.id;
    const { orderId, rating, comment } = req.body as {
      orderId?: unknown;
      rating?: unknown;
      comment?: unknown;
    };
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (typeof orderId !== 'string' || !ObjectId.isValid(orderId)) {
      return res.status(400).json({ success: false, message: 'Invalid order id' });
    }
    if (
      typeof rating !== 'number' ||
      !Number.isInteger(rating) ||
      rating < 1 ||
      rating > 5 ||
      typeof comment !== 'string' ||
      !comment.trim()
    ) {
      return res.status(400).json({ success: false, message: 'Rating must be an integer 1–5 and comment must be non-empty text' });
    }
    const trimmedComment = comment.trim();
    if (trimmedComment.length > 1000) {
      return res.status(400).json({ success: false, message: 'Comment must be 1000 characters or fewer' });
    }

    const db = await getDatabase();
    const orderObjectId = new ObjectId(orderId);
    const order = await db.collection('orders').findOne({
      _id: orderObjectId,
      buyerId: new ObjectId(userId),
      status: 'delivered',
    });
    if (!order) {
      return res.status(403).json({ success: false, message: 'A review is available only for your delivered orders' });
    }
    if (!ObjectId.isValid(order.sellerId) || !ObjectId.isValid(order.listingId)) {
      return res.status(409).json({ success: false, message: 'Order is missing seller or listing information' });
    }
    if (await db.collection('reviews').findOne({ orderId: orderObjectId })) {
      return res.status(409).json({ success: false, message: 'This order already has a review' });
    }

    const review = {
      orderId: orderObjectId,
      reviewerId: new ObjectId(userId),
      sellerId: new ObjectId(String(order.sellerId)),
      listingId: new ObjectId(String(order.listingId)),
      rating,
      comment: trimmedComment,
      createdAt: new Date(),
    };
    const result = await db.collection('reviews').insertOne(review);
    return res.status(201).json({ success: true, data: { review: { ...review, _id: result.insertedId } } });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      return res.status(409).json({ success: false, message: 'This order already has a review' });
    }
    return res.status(500).json({ success: false, message: (error as Error).message });
  }
});

export default router;
