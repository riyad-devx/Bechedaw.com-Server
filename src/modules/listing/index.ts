import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireApprovedSeller } from '../../middleware/auth';

const router = Router();

// GET /api/listing - Public: approved listings only; Owner: all their listings
router.get('/', async (req, res) => {
  try {
    const db = await getDatabase();

    // Determine filter based on authentication
    // If auth user, show all their listings (pending, approved, rejected)
    // If no auth user, show only approved listings
    let query: any = {};

    const sellerScopeRequested = typeof req.query.sellerId === 'string';
    if (req.user?.role === 'seller' && req.user.sellerStatus === 'approved' && req.user.id) {
      if (!ObjectId.isValid(req.user.id)) return res.status(401).json({ success: false, message: 'Invalid account id' });
      query.sellerId = new ObjectId(req.user.id);
    } else {
      if (sellerScopeRequested) {
        return res.status(403).json({ success: false, message: 'An approved seller account is required' });
      }
      // Unauthenticated visitor: show ONLY approved listings
      query.status = 'approved';
    }

    if (req.query.featured === 'true') {
      query.isFeatured = true;
    }

    // ---- Search title and description safely ----
    const searchValue = (req.query?.search as string) || undefined;
    if (typeof searchValue === 'string' && searchValue.trim()) {
      const escapedSearch = searchValue.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const pattern = new RegExp(escapedSearch, 'i');
      query.$or = [
        { title: { $regex: pattern } },
        { description: { $regex: pattern } },
      ];
    }

    const categoryId = req.query?.categoryId;
    if (typeof categoryId === 'string' && categoryId !== 'all') {
      if (!ObjectId.isValid(categoryId)) {
        return res.status(400).json({ success: false, message: 'Invalid category id' });
      }
      query.categoryId = new ObjectId(categoryId);
    }

    // ---- New filter: condition ----
    const conditionValue = req.query?.condition as string | undefined;
    if (typeof conditionValue === 'string' && conditionValue !== 'any') {
      const validConditions = ['new', 'like-new', 'used', 'refurbished'];
      if (validConditions.includes(conditionValue)) {
        query.condition = conditionValue;
      }
    }

    // ---- New filter: location ----
    const locationValue = req.query?.location as string | undefined;
    if (typeof locationValue === 'string' && locationValue.trim()) {
      query.location = { $regex: locationValue.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
    }

    // ---- New filter: price range ----
    const minPriceValue = req.query?.minPrice as string | undefined;
    const maxPriceValue = req.query?.maxPrice as string | undefined;
    if (typeof minPriceValue === 'string' && !isNaN(Number(minPriceValue)) && Number(minPriceValue) >= 0) {
      query.price = { ...query.price, $gte: Number(minPriceValue) };
    }
    if (typeof maxPriceValue === 'string' && !isNaN(Number(maxPriceValue)) && Number(maxPriceValue) >= 0) {
      query.price = { ...query.price, $lte: Number(maxPriceValue) };
    }

    // ---- New filter: sorting ----
    const sortByValue = req.query?.sortBy as 'createdAt' | 'price' | 'views' | undefined;
    const sortDirValue = req.query?.sortDir as 'asc' | 'desc' | undefined;
    const validSortFields = ['createdAt', 'price', 'views'];
    if (sortByValue && validSortFields.includes(sortByValue)) {
      const direction = sortDirValue === 'desc' ? -1 : 1;
      query.__sort = { [sortByValue as string]: direction };
    } else {
      delete query.__sort;
    }

    const pageValue = Number(req.query?.page ?? 1);
    const limitValue = Number(req.query?.limit ?? 12);
    const page = Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;
    const limit = Number.isInteger(limitValue) ? Math.min(Math.max(limitValue, 1), 50) : 12;
    const sort = query.__sort || { createdAt: -1 };
    delete query.__sort;

    const collection = db.collection('listings');
    const [listings, total] = await Promise.all([
      collection
        .find(query)
        .skip((page - 1) * limit)
        .limit(limit)
        .sort(sort)
        .toArray(),
      collection.countDocuments(query),
    ]);
    return res.json({
      success: true,
      data: {
        listings,
        pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/listing/:id - Public: approved; Owner: all statuses
router.get('/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id } = req.params;
    const listing = await db.collection('listings').findOne({ _id: new ObjectId(id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });

    // Access control:
    // - Public: only approved listings
    // - Owner: ALL their listings (pending, approved, rejected)
    const userId = req.user?.id;
    const isOwner = userId && String(listing.sellerId) === userId;
    const isApproved = listing.status === 'approved';

    if (!isOwner && !isApproved) {
      // Rejected or other status, not owner: 403 Forbidden
      return res.status(403).json({ success: false, message: 'Access denied. This listing is not available.' });
    }

    const category = ObjectId.isValid(listing.categoryId)
      ? await db.collection('categories').findOne({ _id: new ObjectId(String(listing.categoryId)) })
      : null;
    const seller = ObjectId.isValid(listing.sellerId)
      ? await db.collection('users').findOne({ _id: new ObjectId(String(listing.sellerId)) })
      : null;

    const sellerReviews = seller
      ? await db.collection('reviews')
          .find({ sellerId: new ObjectId(String(seller._id)) })
          .toArray()
      : [];
    const sellerRating = sellerReviews.length
      ? Math.round(
          (sellerReviews.reduce((sum, review) => sum + (Number(review.rating) || 0), 0) /
            sellerReviews.length) *
            10
        ) / 10
      : null;

    const similarListings = await db.collection('listings')
      .find({
        status: 'approved',
        categoryId: listing.categoryId,
        _id: { $ne: listing._id },
      })
      .sort({ isFeatured: -1, createdAt: -1 })
      .limit(4)
      .toArray();

    return res.json({
      success: true,
      data: {
        listing,
        category: category
          ? { id: category._id.toString(), name: category.name, image: category.image }
          : null,
        seller: seller
          ? {
              id: seller._id.toString(),
              name: seller.name,
              profileImage: seller.profileImage ?? null,
              location: listing.location ?? null,
              rating: sellerRating,
              reviewCount: sellerReviews.length,
            }
          : null,
        similarListings,
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// POST /api/listing - Authentication + approved seller required
router.post('/', requireApprovedSeller, async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId) return res.status(401).json({ success: false, message: 'Authentication required' });
    if (!ObjectId.isValid(userId)) return res.status(401).json({ success: false, message: 'Invalid account id' });

    const body = (req.body ?? {}) as Record<string, unknown>;

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) return res.status(400).json({ success: false, message: 'Title is required.' });
    if (title.length > 120) return res.status(400).json({ success: false, message: 'Title must be 120 characters or fewer.' });

    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description) return res.status(400).json({ success: false, message: 'Description is required.' });
    if (description.length > 2000) return res.status(400).json({ success: false, message: 'Description must be 2000 characters or fewer.' });

    const categoryIdValue = body.categoryId;
    if (typeof categoryIdValue !== 'string' || !ObjectId.isValid(categoryIdValue)) {
      return res.status(400).json({ success: false, message: 'Please select a valid category.' });
    }

    const conditionValue = body.condition === undefined ? 'used' : body.condition;
    if (typeof conditionValue !== 'string' || !['new', 'like-new', 'used', 'refurbished'].includes(conditionValue)) {
      return res.status(400).json({ success: false, message: 'Condition must be new, like-new, used, or refurbished.' });
    }

    const price = body.price;
    if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
      return res.status(400).json({ success: false, message: 'Price must be a number greater than 0.' });
    }
    if (price > 1_000_000_000) {
      return res.status(400).json({ success: false, message: 'Price is too large.' });
    }

    const location = typeof body.location === 'string' ? body.location.trim() : '';
    if (!location) return res.status(400).json({ success: false, message: 'Location is required.' });
    if (location.length > 120) return res.status(400).json({ success: false, message: 'Location must be 120 characters or fewer.' });

    const rawImages = body.images === undefined ? [] : body.images;
    if (!Array.isArray(rawImages)) {
      return res.status(400).json({ success: false, message: 'Images must be an array of image URLs.' });
    }
    if (rawImages.length > 6) {
      return res.status(400).json({ success: false, message: 'You can upload up to 6 images.' });
    }
    const images: string[] = [];
    for (const rawImage of rawImages) {
      if (typeof rawImage !== 'string' || !rawImage.trim()) {
        return res.status(400).json({ success: false, message: 'Each image must be a valid URL.' });
      }
      const imageUrl = rawImage.trim();
      try {
        const parsed = new URL(imageUrl);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return res.status(400).json({ success: false, message: 'Each image must be a valid URL.' });
        }
      } catch {
        return res.status(400).json({ success: false, message: 'Each image must be a valid URL.' });
      }
      images.push(imageUrl);
    }

    const db = await getDatabase();
    const categoryObjectId = new ObjectId(categoryIdValue);
    const selectedCategory = await db.collection('categories').findOne({
      _id: categoryObjectId,
      isActive: true,
    });
    if (!selectedCategory) return res.status(400).json({ success: false, message: 'Selected category is unavailable.' });

    const now = new Date();
    // status and sellerId are always assigned by the server. Any status,
    // sellerId, isFeatured, or views values sent by the client are ignored.
    const newListing = {
      _id: new ObjectId(),
      title,
      description,
      categoryId: categoryObjectId,
      condition: conditionValue,
      price,
      location,
      images,
      status: 'pending' as const,
      isFeatured: false,
      views: 0,
      createdAt: now,
      updatedAt: now,
      sellerId: new ObjectId(userId),
    };
    await db.collection('listings').insertOne(newListing);
    return res.json({ success: true, data: { listing: newListing } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/listing/:id - Authentication + approved seller + ownership required
router.patch('/:id', requireApprovedSeller, async (req, res) => {
  try {
    const db = await getDatabase();
    const { id } = req.params;

    // Ownership check: only the seller who created the listing can edit it
    const listing = await db.collection('listings').findOne({ _id: new ObjectId(id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });
    if (String(listing.sellerId) !== req.user?.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only edit your own listings.' });
    }

    const { title, description, categoryId, condition, price, location, images } = req.body as Record<string, unknown>;
    if (title !== undefined && (typeof title !== 'string' || !title.trim())) return res.status(400).json({ success: false, message: 'Title must be a non-empty string' });
    if (description !== undefined && typeof description !== 'string') return res.status(400).json({ success: false, message: 'Description must be a string' });
    if (categoryId !== undefined && !ObjectId.isValid(String(categoryId))) return res.status(400).json({ success: false, message: 'Invalid category id' });
    if (condition !== undefined && !['new', 'like-new', 'used', 'refurbished'].includes(String(condition))) return res.status(400).json({ success: false, message: 'Invalid condition' });
    if (price !== undefined && (typeof price !== 'number' || !Number.isFinite(price) || price < 0)) return res.status(400).json({ success: false, message: 'Invalid price' });
    if (location !== undefined && typeof location !== 'string') return res.status(400).json({ success: false, message: 'Location must be a string' });
    if (images !== undefined && (!Array.isArray(images) || !images.every((image) => typeof image === 'string'))) return res.status(400).json({ success: false, message: 'Images must be an array of strings' });
    if (categoryId !== undefined) {
      const selectedCategory = await db.collection('categories').findOne({ _id: new ObjectId(String(categoryId)), isActive: true });
      if (!selectedCategory) return res.status(400).json({ success: false, message: 'Category is unavailable' });
    }
    const updatedListing = {
      ...(title !== undefined ? { title: (title as string).trim() } : {}),
      ...(description !== undefined ? { description: (description as string).trim() } : {}),
      ...(categoryId !== undefined ? { categoryId: new ObjectId(String(categoryId)) } : {}),
      ...(condition !== undefined ? { condition } : {}),
      ...(price !== undefined ? { price } : {}),
      ...(location !== undefined ? { location: (location as string).trim() } : {}),
      ...(images !== undefined ? { images } : {}),
      updatedAt: new Date(),
    };
    await db.collection('listings').updateOne(
      { _id: new ObjectId(id) },
      { $set: updatedListing }
    );
    return res.json({ success: true, data: { listing: updatedListing } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// DELETE /api/listing/:id - Authentication + approved seller + ownership required
router.delete('/:id', requireApprovedSeller, async (req, res) => {
  try {
    if (!ObjectId.isValid(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid listing id' });
    const db = await getDatabase();
    const { id } = req.params;

    // Ownership check: only the seller who created the listing can delete it
    const listing = await db.collection('listings').findOne({ _id: new ObjectId(id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });
    if (String(listing.sellerId) !== req.user?.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only delete your own listings.' });
    }

    const ordersWithListing = await db.collection('orders').countDocuments({ listingId: new ObjectId(id) });
    if (ordersWithListing > 0) {
      return res.status(409).json({ success: false, message: 'Cannot delete listing with existing orders. Preserve historical records.' });
    }
    await db.collection('listings').deleteOne({ _id: new ObjectId(id) });
    return res.json({ success: true, data: { deleted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
