import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireApprovedSeller } from '../../middleware/auth';

const router = Router();

const VALID_CONDITIONS = ['new', 'like-new', 'used', 'refurbished'];
const VALID_SORT_FIELDS = ['createdAt', 'price', 'views'] as const;
type SortField = (typeof VALID_SORT_FIELDS)[number];

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function parseImages(value: unknown): { images: string[] } | { error: string } {
  if (!Array.isArray(value)) {
    return { error: 'Images must be an array of image URLs.' };
  }
  if (value.length > 6) {
    return { error: 'You can upload up to 6 images.' };
  }
  const images: string[] = [];
  for (const rawImage of value) {
    if (typeof rawImage !== 'string' || !rawImage.trim()) {
      return { error: 'Each image must be a valid URL.' };
    }
    const imageUrl = rawImage.trim();
    if (!isValidHttpUrl(imageUrl)) {
      return { error: 'Each image must be a valid URL.' };
    }
    images.push(imageUrl);
  }
  return { images };
}

// GET /api/listing - Public: approved listings only by default.
// Approved sellers can request `mine=true` (or their own sellerId) to see all
// statuses for their own listings. An explicit sellerId filters public listings.
router.get('/', async (req, res) => {
  try {
    const db = await getDatabase();
    const query: Record<string, unknown> = {};

    const mineRequested = req.query.mine === 'true';
    const sellerIdQuery =
      typeof req.query.sellerId === 'string' && req.query.sellerId.trim()
        ? req.query.sellerId.trim()
        : null;

    if (mineRequested) {
      if (!req.user?.id) {
        return res.status(401).json({ success: false, message: 'Authentication required' });
      }
      if (
        req.user.role !== 'seller' ||
        req.user.sellerStatus !== 'approved' ||
        !ObjectId.isValid(req.user.id)
      ) {
        return res.status(403).json({ success: false, message: 'An approved seller account is required' });
      }
      query.sellerId = new ObjectId(req.user.id);
    } else {
      // Both 'approved' and 'active' are publicly purchasable statuses. Keep
      // public browse consistent with listing detail and checkout eligibility.
      query.status = { $in: ['approved', 'active'] };
      if (sellerIdQuery) {
        if (!ObjectId.isValid(sellerIdQuery)) {
          return res.status(400).json({ success: false, message: 'Invalid seller id' });
        }
        query.sellerId = new ObjectId(sellerIdQuery);
        if (
          req.user?.id === sellerIdQuery &&
          req.user.role === 'seller' &&
          req.user.sellerStatus === 'approved'
        ) {
          // Seller viewing their own public profile scope keeps management access.
          delete query.status;
        }
      }
    }

    if (req.query.featured === 'true') {
      query.isFeatured = true;
    }

    const searchValue = req.query.search;
    if (typeof searchValue === 'string' && searchValue.trim()) {
      const pattern = new RegExp(escapeRegex(searchValue.trim()), 'i');
      query.$or = [
        { title: { $regex: pattern } },
        { description: { $regex: pattern } },
      ];
    }

    const categoryId = req.query.categoryId;
    if (typeof categoryId === 'string' && categoryId !== '' && categoryId !== 'all') {
      if (!ObjectId.isValid(categoryId)) {
        return res.status(400).json({ success: false, message: 'Invalid category id' });
      }
      query.categoryId = new ObjectId(categoryId);
    }

    const conditionValue = req.query.condition;
    if (typeof conditionValue === 'string' && conditionValue !== '' && conditionValue !== 'any') {
      if (!VALID_CONDITIONS.includes(conditionValue)) {
        return res.status(400).json({ success: false, message: 'Invalid condition filter' });
      }
      query.condition = conditionValue;
    }

    const locationValue = req.query.location;
    if (typeof locationValue === 'string' && locationValue.trim()) {
      query.location = { $regex: escapeRegex(locationValue.trim()), $options: 'i' };
    }

    const priceFilter: Record<string, number> = {};
    const minPriceValue = req.query.minPrice;
    const maxPriceValue = req.query.maxPrice;
    if (typeof minPriceValue === 'string' && minPriceValue.trim() !== '') {
      const minPrice = Number(minPriceValue);
      if (!Number.isFinite(minPrice) || minPrice < 0) {
        return res.status(400).json({ success: false, message: 'Invalid minimum price' });
      }
      priceFilter.$gte = minPrice;
    }
    if (typeof maxPriceValue === 'string' && maxPriceValue.trim() !== '') {
      const maxPrice = Number(maxPriceValue);
      if (!Number.isFinite(maxPrice) || maxPrice < 0) {
        return res.status(400).json({ success: false, message: 'Invalid maximum price' });
      }
      priceFilter.$lte = maxPrice;
    }
    if (
      typeof priceFilter.$gte === 'number' &&
      typeof priceFilter.$lte === 'number' &&
      priceFilter.$gte > priceFilter.$lte
    ) {
      return res.status(400).json({ success: false, message: 'Minimum price cannot exceed maximum price' });
    }
    if (Object.keys(priceFilter).length > 0) {
      query.price = priceFilter;
    }

    const sortByRaw = req.query.sortBy;
    const sortBy: SortField =
      typeof sortByRaw === 'string' && (VALID_SORT_FIELDS as readonly string[]).includes(sortByRaw)
        ? (sortByRaw as SortField)
        : 'createdAt';
    const sortDirRaw = req.query.sortDir;
    const sortDir =
      sortDirRaw === 'asc' || sortDirRaw === 'desc'
        ? sortDirRaw
        : sortBy === 'createdAt'
          ? 'desc'
          : 'asc';
    const sort: Record<string, 1 | -1> = { [sortBy]: sortDir === 'asc' ? 1 : -1 };

    const pageValue = Number(req.query.page ?? 1);
    const limitValue = Number(req.query.limit ?? 12);
    const page = Number.isInteger(pageValue) && pageValue > 0 ? pageValue : 1;
    const limit = Number.isInteger(limitValue) ? Math.min(Math.max(limitValue, 1), 50) : 12;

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
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/listing/:id - Public: approved/sold; Owner or admin: all statuses
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid listing id' });
    }
    const db = await getDatabase();
    const listingId = new ObjectId(id);
    const listing = await db.collection('listings').findOne({ _id: listingId });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });

    const user = req.user;
    const isOwner = Boolean(user?.id && String(listing.sellerId) === user.id);
    const isAdmin = user?.role === 'admin';
    const isPubliclyVisible = ['approved', 'sold', 'active'].includes(String(listing.status));

    if (!isOwner && !isAdmin && !isPubliclyVisible) {
      return res.status(403).json({ success: false, message: 'Access denied. This listing is not available.' });
    }

    if (!isOwner) {
      await db.collection('listings').updateOne({ _id: listingId }, { $inc: { views: 1 } });
      listing.views = (typeof listing.views === 'number' ? listing.views : 0) + 1;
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
        status: { $in: ['approved', 'active'] },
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
    if (typeof conditionValue !== 'string' || !VALID_CONDITIONS.includes(conditionValue)) {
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

    const rawImages = body.images;
    if (!Array.isArray(rawImages) || rawImages.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one listing image is required.' });
    }
    const parsedImages = parseImages(rawImages);
    if ('error' in parsedImages) {
      return res.status(400).json({ success: false, message: parsedImages.error });
    }
    const images = parsedImages.images;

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
    return res.status(201).json({ success: true, data: { listing: newListing } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/listing/:id - Authentication + approved seller + ownership required
router.patch('/:id', requireApprovedSeller, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid listing id' });
    }
    const db = await getDatabase();
    const listingId = new ObjectId(id);

    // Ownership check: only the seller who created the listing can edit it
    const listing = await db.collection('listings').findOne({ _id: listingId });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });
    if (String(listing.sellerId) !== req.user?.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only edit your own listings.' });
    }
    if (listing.status === 'sold') {
      return res.status(409).json({ success: false, message: 'Sold listings cannot be edited.' });
    }
    const activeOrders = await db.collection('orders').countDocuments({
      listingId,
      status: { $nin: ['cancelled', 'refunded'] },
    });
    if (activeOrders > 0) {
      return res.status(409).json({ success: false, message: 'Listings with an active order cannot be edited.' });
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const updates: Record<string, unknown> = {};
    let hasField = false;

    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return res.status(400).json({ success: false, message: 'Title must be a non-empty string.' });
      }
      if (body.title.trim().length > 120) {
        return res.status(400).json({ success: false, message: 'Title must be 120 characters or fewer.' });
      }
      updates.title = body.title.trim();
      hasField = true;
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || !body.description.trim()) {
        return res.status(400).json({ success: false, message: 'Description must be a non-empty string.' });
      }
      if (body.description.trim().length > 2000) {
        return res.status(400).json({ success: false, message: 'Description must be 2000 characters or fewer.' });
      }
      updates.description = body.description.trim();
      hasField = true;
    }
    if (body.categoryId !== undefined) {
      if (typeof body.categoryId !== 'string' || !ObjectId.isValid(body.categoryId)) {
        return res.status(400).json({ success: false, message: 'Invalid category id.' });
      }
      const categoryObjectId = new ObjectId(body.categoryId);
      const selectedCategory = await db.collection('categories').findOne({ _id: categoryObjectId, isActive: true });
      if (!selectedCategory) {
        return res.status(400).json({ success: false, message: 'Category is unavailable.' });
      }
      updates.categoryId = categoryObjectId;
      hasField = true;
    }
    if (body.condition !== undefined) {
      if (typeof body.condition !== 'string' || !VALID_CONDITIONS.includes(body.condition)) {
        return res.status(400).json({ success: false, message: 'Invalid condition.' });
      }
      updates.condition = body.condition;
      hasField = true;
    }
    if (body.price !== undefined) {
      if (
        typeof body.price !== 'number' ||
        !Number.isFinite(body.price) ||
        body.price <= 0 ||
        body.price > 1_000_000_000
      ) {
        return res.status(400).json({ success: false, message: 'Price must be a positive number within range.' });
      }
      updates.price = body.price;
      hasField = true;
    }
    if (body.location !== undefined) {
      if (typeof body.location !== 'string' || !body.location.trim()) {
        return res.status(400).json({ success: false, message: 'Location must be a non-empty string.' });
      }
      if (body.location.trim().length > 120) {
        return res.status(400).json({ success: false, message: 'Location must be 120 characters or fewer.' });
      }
      updates.location = body.location.trim();
      hasField = true;
    }
    if (body.images !== undefined) {
      const parsedImages = parseImages(body.images);
      if ('error' in parsedImages) {
        return res.status(400).json({ success: false, message: parsedImages.error });
      }
      updates.images = parsedImages.images;
      hasField = true;
    }

    if (!hasField) {
      return res.status(400).json({ success: false, message: 'No editable listing fields were provided.' });
    }

    // Edited listings return to moderation before becoming public again.
    updates.status = 'pending';
    updates.isFeatured = false;
    updates.updatedAt = new Date();

    await db.collection('listings').updateOne({ _id: listingId }, { $set: updates });
    const updatedListing = await db.collection('listings').findOne({ _id: listingId });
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
    const listingId = new ObjectId(req.params.id);

    // Ownership check: only the seller who created the listing can delete it
    const listing = await db.collection('listings').findOne({ _id: listingId });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });
    if (String(listing.sellerId) !== req.user?.id) {
      return res.status(403).json({ success: false, message: 'Unauthorized. You can only delete your own listings.' });
    }

    const ordersWithListing = await db.collection('orders').countDocuments({ listingId });
    if (ordersWithListing > 0) {
      return res.status(409).json({ success: false, message: 'Cannot delete listing with existing orders. Preserve historical records.' });
    }
    await db.collection('listings').deleteOne({ _id: listingId });
    return res.json({ success: true, data: { deleted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
