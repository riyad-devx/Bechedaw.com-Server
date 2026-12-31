import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';

const router = Router();

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ObjectId.isValid(id);
}

function toObjectId(id: string): ObjectId {
  return new ObjectId(id);
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

// Profile images must be uploaded through Bechedaw's ImgBB pipeline (the same
// host restriction used at signup) so arbitrary or dangerous schemes are
// never stored on user profiles.
function isAllowedProfileImageHost(value: string): boolean {
  if (!isValidHttpUrl(value)) return false;
  try {
    const hostname = new URL(value).hostname;
    return hostname === 'i.ibb.co' || hostname.endsWith('.ibb.co');
  } catch {
    return false;
  }
}

router.get('/profile', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!isValidId(userId)) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const user = await db.collection('users').findOne({ _id: toObjectId(userId) });
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    const orderStats = await db.collection('orders').aggregate([
      { $match: { buyerId: toObjectId(userId) } },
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
    if (!isValidId(userId)) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const body = (req.body ?? {}) as Record<string, unknown>;
    const update: Record<string, unknown> = { updatedAt: new Date() };
    let hasField = false;

    if (body.businessName !== undefined) {
      if (typeof body.businessName !== 'string' || body.businessName.trim().length > 120) {
        return res.status(400).json({ success: false, message: 'Business name must be at most 120 characters' });
      }
      update.businessName = body.businessName.trim();
      hasField = true;
    }
    if (body.businessDescription !== undefined) {
      if (typeof body.businessDescription !== 'string' || body.businessDescription.trim().length > 1000) {
        return res.status(400).json({ success: false, message: 'Business description must be at most 1000 characters' });
      }
      update.businessDescription = body.businessDescription.trim();
      hasField = true;
    }
    if (body.contactInfo !== undefined) {
      if (typeof body.contactInfo !== 'string' || body.contactInfo.trim().length > 200) {
        return res.status(400).json({ success: false, message: 'Contact information must be at most 200 characters' });
      }
      update.contactInfo = body.contactInfo.trim();
      hasField = true;
    }
    if (body.image !== undefined) {
      if (typeof body.image !== 'string' || body.image.trim().length > 500) {
        return res.status(400).json({ success: false, message: 'Profile image must be at most 500 characters' });
      }
      const imageValue = body.image.trim();
      if (imageValue && !isAllowedProfileImageHost(imageValue)) {
        return res.status(400).json({
          success: false,
          message: 'Profile image must be uploaded through Bechedaw (ImgBB) and use https.',
        });
      }
      update.profileImage = imageValue;
      hasField = true;
    }

    if (!hasField) {
      return res.status(400).json({ success: false, message: 'No profile fields were provided' });
    }

    const result = await db.collection('users').updateOne(
      { _id: toObjectId(userId) },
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
          ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
          : null;
        const seller = ObjectId.isValid(order.sellerId)
          ? await db.collection('users').findOne({ _id: new ObjectId(String(order.sellerId)) })
          : null;
        const payment = await db.collection('payments').findOne({ orderId: order._id });

        const price = listing?.price !== undefined ? listing.price : 0;
        const title = listing?.title ? listing.title : 'Untitled';
        const id = order._id.toString();

        return {
          id,
          _id: id,
          status: order.status,
          paymentStatus: payment?.status ?? order.paymentStatus ?? 'pending',
          transactionId: typeof payment?.transactionId === 'string' ? payment.transactionId : null,
          amount: order.amount,
          createdAt: order.createdAt,
          listingId: order.listingId ? String(order.listingId) : null,
          listingTitle: title,
          title,
          listingPrice: price,
          sellerId: order.sellerId ? String(order.sellerId) : null,
          sellerName: typeof seller?.name === 'string' ? seller.name : null,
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
      ? await db.collection('listings').findOne({ _id: new ObjectId(String(order.listingId)) })
      : null;
    const buyer = ObjectId.isValid(order.buyerId)
      ? await db.collection('users').findOne({ _id: new ObjectId(String(order.buyerId)) })
      : null;
    const seller = ObjectId.isValid(order.sellerId)
      ? await db.collection('users').findOne({ _id: new ObjectId(String(order.sellerId)) })
      : null;
    const category = listing && ObjectId.isValid(listing.categoryId)
      ? await db.collection('categories').findOne({ _id: new ObjectId(String(listing.categoryId)) })
      : null;
    const payment = await db.collection('payments').findOne({ orderId: order._id });
    const existingReview = await db.collection('reviews').findOne({ orderId: order._id });

    const id = order._id.toString();
    const orderData = {
      id,
      _id: id,
      status: order.status ? order.status : 'unknown',
      paymentStatus: payment?.status ?? order.paymentStatus ?? 'pending',
      amount: order.amount,
      createdAt: order.createdAt,
      listing: listing
        ? {
            id: listing._id.toString(),
            _id: listing._id.toString(),
            title: listing.title,
            description: listing.description,
            condition: listing.condition,
            price: listing.price,
            images: Array.isArray(listing.images) ? listing.images : [],
            categoryId: listing.categoryId ? listing.categoryId.toString() : '',
            category: category?.name ?? '',
          }
        : null,
      buyer: buyer
        ? {
            id: buyer._id.toString(),
            _id: buyer._id.toString(),
            name: buyer.name,
            email: buyer.email,
          }
        : null,
      seller: seller
        ? {
            id: seller._id.toString(),
            _id: seller._id.toString(),
            name: seller.name,
            email: seller.email,
          }
        : null,
      shippingAddress: order.shippingAddress,
      transactionId: typeof payment?.transactionId === 'string' ? payment.transactionId : null,
      hasReview: Boolean(existingReview),
    };

    return res.json({ success: true, data: { order: orderData } });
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

    if (order.status !== 'shipped') {
      return res.status(400).json({
        success: false,
        message: 'Order cannot be marked as delivered yet. Wait for the seller to ship the item.',
      });
    }

    const result = await db.collection('orders').updateOne(
      { _id: orderObjectId, buyerId: order.buyerId, status: 'shipped' },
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

    const body = (req.body ?? {}) as { rating?: unknown; comment?: unknown };
    const { id: buyerId } = req.user as { id: string };

    if (!isValidId(buyerId)) return res.status(401).json({ success: false, message: 'Authentication required' });
    if (typeof body.rating !== 'number' || !Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) {
      return res.status(400).json({ success: false, message: 'Rating must be an integer from 1 to 5' });
    }
    if (typeof body.comment !== 'string' || !body.comment.trim()) {
      return res.status(400).json({ success: false, message: 'Comment must be non-empty text' });
    }
    const comment = body.comment.trim();
    if (comment.length > 1000) {
      return res.status(400).json({ success: false, message: 'Comment must be 1000 characters or fewer' });
    }

    const orderObjectId = new ObjectId(req.params.id);
    const order = await db.collection('orders').findOne({
      _id: orderObjectId,
      buyerId: toObjectId(buyerId),
      status: 'delivered',
    });
    if (!order) {
      return res.status(403).json({ success: false, message: 'You can only review delivered orders' });
    }
    if (!ObjectId.isValid(order.sellerId) || !ObjectId.isValid(order.listingId)) {
      return res.status(409).json({ success: false, message: 'Order is missing seller or listing information' });
    }

    const existingReview = await db.collection('reviews').findOne({ orderId: orderObjectId });
    if (existingReview) {
      return res.status(409).json({ success: false, message: 'This order already has a review' });
    }

    const review = {
      orderId: orderObjectId,
      reviewerId: toObjectId(buyerId),
      sellerId: toObjectId(String(order.sellerId)),
      listingId: toObjectId(String(order.listingId)),
      rating: body.rating,
      comment,
      createdAt: new Date(),
    };

    try {
      const result = await db.collection('reviews').insertOne(review);
      return res.status(201).json({ success: true, data: { review: { ...review, _id: result.insertedId } } });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        return res.status(409).json({ success: false, message: 'This order already has a review' });
      }
      throw error;
    }
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/reviews', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: buyerId } = req.user as { id: string };
    if (!isValidId(buyerId)) return res.status(401).json({ success: false, message: 'Unauthorized' });

    const reviews = await db.collection('reviews')
      .find({ reviewerId: toObjectId(buyerId) })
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
        const seller = order && ObjectId.isValid(order.sellerId)
          ? await db.collection('users').findOne({ _id: new ObjectId(String(order.sellerId)) })
          : null;

        return {
          id: review._id.toString(),
          _id: review._id.toString(),
          rating: review.rating ?? 0,
          comment: review.comment ?? '',
          createdAt: review.createdAt,
          orderId: review.orderId ? review.orderId.toString() : '',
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
    const objectIds = wishlistIds
      .map((value) => {
        if (value instanceof ObjectId) return value;
        if (typeof value === 'string' && ObjectId.isValid(value)) return new ObjectId(value);
        return null;
      })
      .filter((value): value is ObjectId => value !== null);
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
    if (typeof add !== 'boolean') {
      return res.status(400).json({ success: false, message: 'add must be a boolean' });
    }
    const listing = await db.collection('listings').findOne({ _id: toObjectId(listingId) });
    if (!listing || listing.status !== 'approved') {
      return res.status(404).json({ success: false, message: 'Approved listing not found' });
    }

    const users = db.collection<{ wishlist: ObjectId[] }>('users');
    if (add) {
      await users.updateOne({ _id: toObjectId(userId) }, { $addToSet: { wishlist: toObjectId(listingId) } });
    } else {
      await users.updateOne({ _id: toObjectId(userId) }, { $pull: { wishlist: toObjectId(listingId) } });
    }
    return res.json({ success: true, data: { wishlisted: add } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
