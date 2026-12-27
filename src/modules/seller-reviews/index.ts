import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireAdmin } from '../../middleware/auth';

const router = Router();

// GET /api/seller-reviews - Get reviews for the authenticated seller's listings
router.get('/', async (req, res) => {
  try {
    const userId = req.user?.id as string;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const db = await getDatabase();

    // Get reviews where the sellerId matches the authenticated user
    // Also include order and listing info for context
    const reviews = await db.collection('reviews')
      .find({ sellerId: new ObjectId(userId) })
      .sort({ createdAt: -1 })
      .toArray();

    const reviewsWithDetails = await Promise.all(
      reviews.map(async (review) => {
        const order = await db.collection('orders').findOne({ _id: review.orderId });
        const listing = order ? await db.collection('listings').findOne({ _id: order.listingId }) : null;
        const buyer = order ? await db.collection('users').findOne({ _id: order.buyerId }) : null;

        return {
          _id: review._id.toString(),
          rating: review.rating,
          comment: review.comment,
          createdAt: review.createdAt,
          listingTitle: listing ? listing.title : 'Unknown listing',
          buyerName: buyer ? buyer.name : 'Unknown buyer',
          orderId: review.orderId.toString(),
        };
      })
    );

    return res.json({ success: true, data: { reviews: reviewsWithDetails } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;