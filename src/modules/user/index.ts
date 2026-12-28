import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';

type AuthUser = {
  id: string;
  role?: string | null;
};

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ObjectId.isValid(id);
}

function toObjectId(id: string): ObjectId {
  return new ObjectId(id);
}

const router = Router();

router.get('/profile', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const user = await db.collection('users').findOne({ _id: new ObjectId(userId) });
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    const orderStats = await db.collection('orders').aggregate([
      { $match: { buyerId: new ObjectId(userId) } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalSpent: {
            $sum: {
              $cond: [
                { $in: ['$paymentStatus', ['paid']] },
                { $ifNull: ['$amount', 0] },
                0,
              ],
            },
          },
        },
      },
      { $project: { _id: 0, totalOrders: 1, totalSpent: 1 } },
    ]).toArray();

    const profile = {
      id: user._id.toString(),
      _id: user._id.toString(),
      name: typeof user.name === 'string' ? user.name : '',
      email: typeof user.email === 'string' ? user.email : '',
      role: typeof user.role === 'string' ? user.role : 'user',
      sellerStatus: typeof user.sellerStatus === 'string' ? user.sellerStatus : null,
      isBanned: Boolean(user.isBanned),
      businessName: typeof user.businessName === 'string' ? user.businessName : '',
      businessDescription:
        typeof user.businessDescription === 'string' ? user.businessDescription : '',
      contactInfo: typeof user.contactInfo === 'string' ? user.contactInfo : '',
      image: typeof user.profileImage === 'string' ? user.profileImage : '',
      profileImage: typeof user.profileImage === 'string' ? user.profileImage : '',
      wishlistCount: Array.isArray(user.wishlist) ? user.wishlist.length : 0,
      totalOrders: orderStats[0]?.totalOrders ?? 0,
      totalSpent: orderStats[0]?.totalSpent ?? 0,
    };
    return res.json({ success: true, data: profile });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.patch('/profile', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const body = req.body as {
      businessName?: string;
      businessDescription?: string;
      contactInfo?: string;
      image?: string;
    };
    const update: any = { updatedAt: new Date() };
    if (body.businessName !== undefined) update.businessName = body.businessName;
    if (body.businessDescription !== undefined) update.businessDescription = body.businessDescription;
    if (body.contactInfo !== undefined) update.contactInfo = body.contactInfo;
    if (body.image !== undefined) update.profileImage = body.image;
    const result = await db.collection('users').updateOne(
      { _id: new ObjectId(userId) },
      { $set: update }
    );
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'User not found' });
    return res.json({ success: true, data: { modified: result.modifiedCount > 0 } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/orders', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: buyerId } = req.user as { id: string };
    if (!buyerId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    if (!ObjectId.isValid(buyerId)) return res.status(401).json({ success: false, message: 'Invalid account id' });

    const orders = await db.collection('orders')
      .find({ buyerId: new ObjectId(buyerId) })
      .sort({ createdAt: -1 })
      .toArray();

    const ordersWithDetails = await Promise.all(
      orders.map(async (order) => {
        const listing = ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: new ObjectId(order.listingId as string) })
          : null;
        const payment = await db.collection('payments').findOne({ orderId: order._id });

        const price = listing?.price !== undefined ? listing.price : 0;
        const title = listing?.title ? listing.title : 'Untitled';

        return {
          _id: order._id.toString(),
          status: order.status,
          paymentStatus: payment ? payment.status : 'pending',
          amount: order.amount,
          createdAt: order.createdAt,
          listingId: order.listingId,
          listingTitle: title,
          listingPrice: price,
          sellerId: order.sellerId,
        };
      })
    );

    return res.json({ success: true, data: { orders: ordersWithDetails } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/orders/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid order id' });

    const orderObjectId = new ObjectId(req.params.id);
    const order = await db.collection('orders').findOne({ _id: orderObjectId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const { id: buyerId } = req.user as { id: string };
    if (String(order.buyerId) !== buyerId) {
      return res.status(403).json({ success: false, message: 'You are not authorized to view this order' });
    }

    const listing = ObjectId.isValid(order.listingId)
      ? await db.collection('listings').findOne({ _id: new ObjectId(order.listingId as string) })
      : null;
    const buyer = ObjectId.isValid(order.buyerId)
      ? await db.collection('users').findOne({ _id: order.buyerId })
      : null;
    const seller = ObjectId.isValid(order.sellerId)
      ? await db.collection('users').findOne({ _id: order.sellerId })
      : null;
    const payment = await db.collection('payments').findOne({ orderId: order._id });

    const status = order.status ? order.status : 'unknown';

    return res.json({ success: true, data: {
      _id: order._id.toString(),
      status: status,
      paymentStatus: payment ? payment.status : 'pending',
      amount: order.amount,
      createdAt: order.createdAt,
      listing: listing
        ? {
            _id: listing._id.toString(),
            title: listing.title,
            description: listing.description,
            condition: listing.condition,
            price: listing.price,
            images: listing.images ? listing.images : [],
            categoryId: listing.categoryId ? listing.categoryId.toString() : '',
          }
        : null,
      buyer: buyer
        ? {
            _id: buyer._id.toString(),
            name: buyer.name,
            email: buyer.email,
          }
        : null,
      seller: seller
        ? {
            _id: seller._id.toString(),
            name: seller.name,
            email: seller.email,
          }
        : null,
      shippingAddress: order.shippingAddress,
    }});
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.patch('/orders/:id/mark-delivered', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid order id' });

    const orderObjectId = new ObjectId(req.params.id);
    const order = await db.collection('orders').findOne({ _id: orderObjectId });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const { id: buyerId } = req.user as { id: string };
    if (String(order.buyerId) !== buyerId) {
      return res.status(403).json({ success: false, message: 'You are not authorized to mark this order as delivered' });
    }

    const status = order.status ? order.status : '';
    let canMarkDelivered = false;
    if (status === 'shipped') {
      canMarkDelivered = true;
    } else if (status === 'confirmed') {
      const p = await db.collection('payments').findOne({ orderId: order._id });
      if (p && p.status === 'paid') {
        canMarkDelivered = true;
      }
    }

    if (!canMarkDelivered) {
      return res.status(400).json({
        success: false,
        message: 'Order cannot be marked as delivered yet. Wait for the seller to ship the item.',
      });
    }

    const result = await db.collection('orders').updateOne(
      { _id: orderObjectId },
      { $set: { status: 'delivered', updatedAt: new Date() } }
    );

    if (result.matchedCount === 0) {
      return res.status(409).json({ success: false, message: 'Order status changed by another request. Please retry.' });
    }

    const updatedOrder = await db.collection('orders').findOne({ _id: orderObjectId });

    return res.json({ success: true, data: { order: updatedOrder } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.post('/orders/:id/review', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid order id' });

    const { rating, comment } = req.body as { rating: number; comment: string };
    const { id: buyerId } = req.user as { id: string };

    if (!buyerId) return res.status(401).json({ success: false, message: 'Authentication required' });
    if (typeof rating !== 'number' || rating < 1 || rating > 5) {
      return res.status(400).json({ success: false, message: 'Rating must be 1-5' });
    }
    if (!comment || comment.trim().length === 0) {
      return res.status(400).json({ success: false, message: 'Comment must be non-empty text' });
    }

    const orderObjectId = new ObjectId(req.params.id);
    const order = await db.collection('orders').findOne({
      _id: orderObjectId,
      buyerId: new ObjectId(buyerId),
      status: 'delivered',
    });
    if (!order) {
      return res.status(403).json({ success: false, message: 'You can only review delivered orders' });
    }

    const existingReview = await db.collection('reviews').findOne({ orderId: orderObjectId });
    if (existingReview) {
      return res.status(409).json({ success: false, message: 'This order already has a review' });
    }

    const seller = ObjectId.isValid(order.sellerId)
      ? await db.collection('users').findOne({ _id: order.sellerId })
      : null;

    const review = {
      orderId: orderObjectId,
      reviewerId: new ObjectId(buyerId),
      sellerId: toObjectId(String(order.sellerId)),
      listingId: toObjectId(String(order.listingId)),
      rating: Math.trunc(rating),
      comment: comment.trim(),
      createdAt: new Date(),
    };

    const result = await db.collection('reviews').insertOne(review);
    return res.status(201).json({ success: true, data: { review: { ...review, _id: result.insertedId } } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/reviews', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: buyerId } = req.user as { id: string };
    if (!buyerId) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const reviews = await db.collection('reviews')
      .find({ reviewerId: new ObjectId(buyerId) })
      .sort({ createdAt: -1 })
      .toArray();

    const reviewsWithDetails = await Promise.all(
      reviews.map(async (review) => {
        const order = ObjectId.isValid(review.orderId)
          ? await db.collection('orders').findOne({ _id: review.orderId })
          : null;
        const listing = order ? ObjectId.isValid(order.listingId)
          ? await db.collection('listings').findOne({ _id: order.listingId })
          : null
          : null;
        const seller = order ? ObjectId.isValid(order.sellerId)
          ? await db.collection('users').findOne({ _id: order.sellerId })
          : null
          : null;

        const rating = review.rating ? review.rating : 0;
        const comment = review.comment ? review.comment : '';

        return {
          _id: review._id.toString(),
          rating: rating,
          comment: comment,
          createdAt: review.createdAt,
          orderId: review.orderId.toString(),
          listingTitle: listing ? listing.title : 'Unknown listing',
          sellerName: seller ? seller.name : 'Unknown seller',
        };
      })
    );

    return res.json({ success: true, data: { reviews: reviewsWithDetails } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/wishlist', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!isValidId(userId)) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const user = await db.collection('users').findOne({ _id: toObjectId(userId) });
    const wishlistIds = Array.isArray(user?.wishlist) ? (user.wishlist as unknown[]) : [];
    const objectIds = wishlistIds.filter((value): value is ObjectId => value instanceof ObjectId);
    if (objectIds.length === 0) return res.json({ success: true, data: { listings: [] } });

    const listings = await db.collection('listings')
      .find({ _id: { $in: objectIds }, status: 'approved' })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ success: true, data: { listings } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.patch('/wishlist', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!isValidId(userId)) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const { listingId, add } = req.body as { listingId?: unknown; add?: unknown };
    if (typeof listingId !== 'string' || !isValidId(listingId)) {
      return res.status(400).json({ success: false, message: 'Valid listing id is required' });
    }
    const listing = await db.collection('listings').findOne({ _id: toObjectId(listingId) });
    if (!listing || listing.status !== 'approved') {
      return res.status(404).json({ success: false, message: 'Approved listing not found' });
    }

    const shouldAdd = add === true;
    const users = db.collection<{ wishlist: ObjectId[] }>('users');
    if (shouldAdd) {
      await users.updateOne({ _id: toObjectId(userId) }, { $addToSet: { wishlist: toObjectId(listingId) } });
    } else {
      await users.updateOne({ _id: toObjectId(userId) }, { $pull: { wishlist: toObjectId(listingId) } });
    }
    return res.json({ success: true, data: { wishlisted: shouldAdd } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
