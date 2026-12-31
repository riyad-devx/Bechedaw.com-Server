import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireApprovedSeller } from '../../middleware/auth';

const router = Router();

// GET /api/seller-reviews - Get reviews for the authenticated approved seller's listings
router.get('/', requireApprovedSeller, async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const db = await getDatabase();

    const reviews = await db.collection('reviews')
      .find({ sellerId: new ObjectId(userId) })
      .sort({ createdAt: -1 })
      .toArray();

    const reviewsWithDetails = await Promise.all(
      reviews.map(async (review) => {
        const order = ObjectId.isValid(review.orderId)
          ? await db.collection('orders').findOne({ _id: new ObjectId(String(review.orderId)) })
          : null;
        const listing = order && ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
          : null;
        const buyer = order && ObjectId.isValid(order.buyerId)
          ? await db.collection('users').findOne({ _id: new ObjectId(String(order.buyerId)) })
          : null;

        return {
          id: review._id.toString(),
          _id: review._id.toString(),
          rating: review.rating,
          comment: review.comment,
          createdAt: review.createdAt,
          listingTitle: listing ? listing.title : 'Unknown listing',
          buyerName: buyer ? buyer.name : 'Unknown buyer',
          orderId: review.orderId ? review.orderId.toString() : '',
        };
      })
    );

    return res.json({ success: true, data: { reviews: reviewsWithDetails } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
