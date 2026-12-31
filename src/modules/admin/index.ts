import { Router, type Response } from 'express';
import { ObjectId } from 'mongodb';
import type { Db } from 'mongodb';
import { getDatabase } from '../../config/db';
import { requireAdmin } from '../../middleware/auth';
import { createRefund, getCheckoutSessionPaymentIntent } from '../../config/stripe';
import { createNotification, type NotificationType } from '../notifications';
import type {
  AdminOverview,
  AdminUser,
  AdminUserDetail,
  AdminSeller,
  AdminSellerDetail,
  AdminListing,
  AdminOrder,
  AdminTransaction,
  AdminReview,
  SellerApplication,
} from '../../types/admin';

const router = Router();

router.use(requireAdmin);

const ORDER_STATUSES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'refunded'];
const LISTING_STATUSES = ['pending', 'approved', 'rejected', 'sold', 'active'];
const CONDITION_VALUES = ['new', 'like-new', 'used', 'refurbished'];
const PAYMENT_STATUSES = ['unpaid', 'paid', 'failed', 'refunded'];
const SELLER_STATUSES = ['pending', 'approved', 'rejected'];

type Query = Record<string, string | undefined>;

interface RefData {
  userNameById: Map<string, string>;
  categoryNameById: Map<string, string>;
  listingTitleById: Map<string, string>;
}

function isValidId(id: unknown): id is string {
  return typeof id === 'string' && ObjectId.isValid(id);
}

function toObjectId(id: string): ObjectId {
  return new ObjectId(id);
}

function idToString(id: unknown): string | null {
  if (id instanceof ObjectId) return id.toString();
  if (typeof id === 'string' && ObjectId.isValid(id)) return id;
  return null;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function asNumber(value: unknown): number {
  return typeof value === 'number' ? value : Number(value) || 0;
}

function asBoolean(value: unknown): boolean {
  return typeof value === 'boolean' ? value : Boolean(value);
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return new Date();
}

async function loadRefData(db: Db): Promise<RefData> {
  const users: any[] = await db.collection('users').find({}).toArray();
  const listings: any[] = await db.collection('listings').find({}).toArray();
  const categories: any[] = await db.collection('categories').find({}).toArray();

  const userNameById = new Map<string, string>();
  for (const user of users) {
    const id = idToString(user._id);
    if (id && typeof user.name === 'string') {
      userNameById.set(id, user.name);
    }
  }

  const categoryNameById = new Map<string, string>();
  for (const category of categories) {
    const id = idToString(category._id);
    if (id && typeof category.name === 'string') {
      categoryNameById.set(id, category.name);
    }
  }

  const listingTitleById = new Map<string, string>();
  for (const listing of listings) {
    const id = idToString(listing._id);
    if (id && typeof listing.title === 'string') {
      listingTitleById.set(id, listing.title);
    }
  }

  return { userNameById, categoryNameById, listingTitleById };
}

function toAdminOrder(order: any, ref: RefData): AdminOrder {
  const buyerId = idToString(order.buyerId);
  const sellerId = idToString(order.sellerId);
  const listingId = idToString(order.listingId);
  return {
    _id: idToString(order._id) ?? '',
    status: asString(order.status),
    paymentStatus: asString(order.paymentStatus),
    amount: asNumber(order.amount),
    createdAt: toDate(order.createdAt),
    buyerName: buyerId ? ref.userNameById.get(buyerId) : undefined,
    sellerName: sellerId ? ref.userNameById.get(sellerId) : undefined,
    listingTitle: listingId ? ref.listingTitleById.get(listingId) : undefined,
  };
}

function toAdminListing(listing: any, ref: RefData): AdminListing {
  const categoryId = idToString(listing.categoryId);
  const sellerId = idToString(listing.sellerId);
  return {
    _id: idToString(listing._id) ?? '',
    title: asString(listing.title),
    description: asString(listing.description),
    categoryId: categoryId ?? '',
    categoryName: categoryId ? ref.categoryNameById.get(categoryId) : undefined,
    condition: asString(listing.condition),
    price: asNumber(listing.price),
    location: asString(listing.location),
    sellerId: sellerId ?? '',
    sellerName: sellerId ? ref.userNameById.get(sellerId) : undefined,
    status: asString(listing.status),
    isFeatured: asBoolean(listing.isFeatured),
    views: asNumber(listing.views),
    images: asStringArray(listing.images),
    createdAt: toDate(listing.createdAt),
  };
}

// GET /api/admin/overview
router.get('/overview', async (req, res) => {
  try {
    const db = await getDatabase();

    const [usersResult, sellersResult, listingsResult, ordersResult, revenueResult, monthlyListings, monthlyOrders] =
      await Promise.all([
        db.collection('users').aggregate([{ $count: 'total' }]).toArray(),
        db.collection('users').aggregate([{ $match: { role: 'seller' } }, { $count: 'total' }]).toArray(),
        db.collection('listings').aggregate([{ $count: 'total' }]).toArray(),
        db.collection('orders').aggregate([{ $count: 'total' }]).toArray(),
        db.collection('payments').aggregate([
          { $match: { status: 'paid' } },
          { $group: { _id: null, totalRevenue: { $sum: '$amount' } } },
          { $project: { _id: 0, totalRevenue: 1 } },
        ]).toArray(),
        db.collection('listings').aggregate([
          { $match: { createdAt: { $type: 'date' } } },
          {
            $group: {
              _id: { $dateTrunc: { date: '$createdAt', unit: 'month' } },
              count: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              month: { $dateToString: { format: '%Y-%m', date: '$_id' } },
              count: 1,
            },
          },
          { $sort: { month: 1 } },
        ]).toArray(),
        db.collection('orders').aggregate([
          { $match: { createdAt: { $type: 'date' } } },
          {
            $group: {
              _id: { $dateTrunc: { date: '$createdAt', unit: 'month' } },
              count: { $sum: 1 },
            },
          },
          {
            $project: {
              _id: 0,
              month: { $dateToString: { format: '%Y-%m', date: '$_id' } },
              count: 1,
            },
          },
          { $sort: { month: 1 } },
        ]).toArray(),
      ]);

    const [
      pendingApplicationsResult,
      monthlyRevenue,
      listingStatusDistribution,
      orderStatusDistribution,
      popularCategories,
      sellerApprovalTrends,
    ] = await Promise.all([
      db.collection('sellerApplications').aggregate([{ $match: { status: 'pending' } }, { $count: 'total' }]).toArray(),
      db.collection('payments').aggregate([
        { $match: { status: 'paid', createdAt: { $type: 'date' } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } },
            revenue: { $sum: '$amount' },
          },
        },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, month: '$_id', revenue: 1 } },
      ]).toArray(),
      db.collection('listings').aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $project: { _id: 0, status: { $ifNull: ['$_id', 'unknown'] }, count: 1 } },
      ]).toArray(),
      db.collection('orders').aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $project: { _id: 0, status: { $ifNull: ['$_id', 'unknown'] }, count: 1 } },
      ]).toArray(),
      db.collection('listings').aggregate([
        { $group: { _id: '$categoryId', count: { $sum: 1 } } },
        { $sort: { count: -1 } },
        { $limit: 8 },
        {
          $lookup: {
            from: 'categories',
            localField: '_id',
            foreignField: '_id',
            as: 'category',
          },
        },
        {
          $project: {
            _id: 0,
            categoryId: { $toString: '$_id' },
            name: { $ifNull: [{ $arrayElemAt: ['$category.name', 0] }, 'Uncategorized'] },
            count: 1,
          },
        },
      ]).toArray(),
      db.collection('sellerApplications').aggregate([
        { $match: { createdAt: { $type: 'date' } } },
        {
          $group: {
            _id: {
              month: { $dateTrunc: { date: '$createdAt', unit: 'month' } },
              status: '$status',
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { month: 1, '_id.status': 1 } },
        {
          $project: {
            _id: 0,
            month: { $dateToString: { format: '%Y-%m', date: '$_id.month' } },
            status: { $ifNull: ['$_id.status', 'unknown'] },
            count: 1,
          },
        },
      ]).toArray(),
    ]);

    const countOf = (result: Array<{ total?: number }>): number =>
      result.length > 0 ? (result[0]?.total ?? 0) : 0;

    const overview: AdminOverview = {
      totalUsers: countOf(usersResult as Array<{ total?: number }>),
      totalSellers: countOf(sellersResult as Array<{ total?: number }>),
      totalListings: countOf(listingsResult as Array<{ total?: number }>),
      totalOrders: countOf(ordersResult as Array<{ total?: number }>),
      totalRevenue: revenueResult.length > 0 ? (revenueResult[0] as { totalRevenue?: number }).totalRevenue ?? 0 : 0,
      monthlyListings: monthlyListings as Array<{ month: string; count: number }>,
      monthlyOrders: monthlyOrders as Array<{ month: string; count: number }>,
      pendingSellerApplications: countOf(pendingApplicationsResult as Array<{ total?: number }>),
      monthlyRevenue: monthlyRevenue as Array<{ month: string; revenue: number }>,
      listingStatusDistribution: listingStatusDistribution as Array<{ status: string; count: number }>,
      orderStatusDistribution: orderStatusDistribution as Array<{ status: string; count: number }>,
      popularCategories: popularCategories as Array<{ categoryId: string; name: string; count: number }>,
      sellerApprovalTrends: sellerApprovalTrends as Array<{ month: string; status: string; count: number }>,
    };

    return res.json({ success: true, data: { overview } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/users
router.get('/users', async (req, res) => {
  try {
    const db = await getDatabase();
    const q = req.query as Query;
    const filter: Record<string, any> = {};

    if (typeof q.search === 'string' && q.search.trim()) {
      const pattern = new RegExp(escapeRegex(q.search.trim()), 'i');
      filter.$or = [{ name: { $regex: pattern } }, { email: { $regex: pattern } }];
    }
    if (q.role) filter.role = q.role;
    if (q.isBanned !== undefined) filter.isBanned = q.isBanned === 'true';

    const users: any[] = await db.collection('users').find(filter).sort({ createdAt: -1 }).limit(100).toArray();

    const rows = await Promise.all(users.map(async (user) => {
      const orderCount = await db.collection('orders').countDocuments({
        $or: [{ buyerId: user._id }, { sellerId: user._id }],
      });
      const listingCount = await db.collection('listings').countDocuments({ sellerId: user._id });
      return {
        _id: idToString(user._id) as string,
        name: asString(user.name),
        email: asString(user.email),
        role: asString(user.role),
        sellerStatus: user.sellerStatus ? asString(user.sellerStatus) : null,
        isBanned: Boolean(user.isBanned),
        orderCount,
        listingCount,
      } as AdminUser;
    }));

    return res.json({ success: true, data: { users: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/users/:id
router.get('/users/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid user id' });
    const db = await getDatabase();
    const user: any = await db.collection('users').findOne({ _id: toObjectId(req.params.id) });
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });

    const orders: any[] = await db.collection('orders').find({
      $or: [{ buyerId: user._id }, { sellerId: user._id }],
    }).toArray();
    const listings: any[] = await db.collection('listings').find({ sellerId: user._id }).toArray();
    const ref = await loadRefData(db);

    const detail: AdminUserDetail = {
      _id: idToString(user._id) as string,
      name: asString(user.name),
      email: asString(user.email),
      role: asString(user.role),
      sellerStatus: user.sellerStatus ? asString(user.sellerStatus) : null,
      isBanned: Boolean(user.isBanned),
      orderCount: orders.length,
      listingCount: listings.length,
      businessName: typeof user.businessName === 'string' ? user.businessName : '',
      businessDescription: typeof user.businessDescription === 'string' ? user.businessDescription : '',
      profileImage: typeof user.profileImage === 'string' ? user.profileImage : null,
      orders: orders.map((order) => toAdminOrder(order, ref)),
      listings: listings.map((listing) => toAdminListing(listing, ref)),
    };

    return res.json({ success: true, data: { user: detail } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/admin/users/:id
router.patch('/users/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid user id' });
    const body = req.body as { isBanned?: unknown };
    if (typeof body.isBanned !== 'boolean') return res.status(400).json({ success: false, message: 'isBanned must be a boolean' });
    if (body.isBanned && req.user?.id === req.params.id) {
      return res.status(400).json({ success: false, message: 'You cannot ban your own admin account' });
    }

    const result = await db.collection('users').updateOne(
      { _id: toObjectId(req.params.id) },
      { $set: { isBanned: body.isBanned, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'User not found' });
    return res.json({ success: true, data: { modified: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// POST /api/admin/users/:id/promote
router.post('/users/:id/promote', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid user id' });

    const result = await db.collection('users').updateOne(
      { _id: toObjectId(req.params.id) },
      { $set: { role: 'seller', sellerStatus: 'approved', updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'User not found' });
    return res.json({ success: true, data: { promoted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/sellers
router.get('/sellers', async (req, res) => {
  try {
    const db = await getDatabase();
    const q = req.query as Query;
    const filter: Record<string, any> = { role: 'seller' };
    if (q.status) {
      if (!SELLER_STATUSES.includes(q.status)) {
        return res.status(400).json({ success: false, message: 'Invalid seller status' });
      }
      filter.sellerStatus = q.status;
    }

    const sellers: any[] = await db.collection('users').find(filter).sort({ createdAt: -1 }).limit(100).toArray();

    const rows = await Promise.all(sellers.map(async (seller) => {
      const listingCount = await db.collection('listings').countDocuments({ sellerId: seller._id });
      const orderCount = await db.collection('orders').countDocuments({ sellerId: seller._id });
      return {
        _id: idToString(seller._id) as string,
        name: asString(seller.name),
        email: asString(seller.email),
        role: asString(seller.role),
        sellerStatus: asString(seller.sellerStatus),
        isBanned: Boolean(seller.isBanned),
        listingCount,
        orderCount,
      } as AdminSeller;
    }));

    return res.json({ success: true, data: { sellers: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/sellers/:id
router.get('/sellers/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid seller id' });
    const db = await getDatabase();
    const seller: any = await db.collection('users').findOne({ _id: toObjectId(req.params.id) });
    if (!seller || seller.role !== 'seller') return res.status(404).json({ success: false, message: 'Seller not found' });

    const listings: any[] = await db.collection('listings').find({ sellerId: seller._id }).toArray();
    const orders: any[] = await db.collection('orders').find({ sellerId: seller._id }).toArray();
    const applications: any[] = await db.collection('sellerApplications').find({ userId: seller._id }).toArray();
    const ref = await loadRefData(db);

    const applicationRows: SellerApplication[] = applications.map((app) => ({
      _id: idToString(app._id) ?? '',
      userId: idToString(app.userId) ?? '',
      businessName: asString(app.businessName),
      businessDescription: asString(app.businessDescription),
      nidOrDocument: asString(app.nidOrDocument),
      status: asString(app.status),
      reviewedBy: idToString(app.reviewedBy),
      reviewedAt: app.reviewedAt instanceof Date ? app.reviewedAt : null,
      createdAt: toDate(app.createdAt),
    }));

    const detail: AdminSellerDetail = {
      _id: idToString(seller._id) ?? '',
      name: asString(seller.name),
      email: asString(seller.email),
      role: asString(seller.role),
      sellerStatus: asString(seller.sellerStatus),
      isBanned: Boolean(seller.isBanned),
      listingCount: listings.length,
      orderCount: orders.length,
      listings: listings.map((listing) => toAdminListing(listing, ref)),
      orders: orders.map((order) => toAdminOrder(order, ref)),
      applications: applicationRows,
    };

    return res.json({ success: true, data: { seller: detail } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/admin/sellers/:id
router.patch('/sellers/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid seller id' });
    const body = req.body as { isBanned?: unknown };
    if (typeof body.isBanned !== 'boolean') return res.status(400).json({ success: false, message: 'isBanned must be a boolean' });
    if (body.isBanned && req.user?.id === req.params.id) {
      return res.status(400).json({ success: false, message: 'You cannot ban your own admin account' });
    }

    const result = await db.collection('users').updateOne(
      { _id: toObjectId(req.params.id) },
      { $set: { isBanned: body.isBanned, updatedAt: new Date() } }
    );
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Seller not found' });
    return res.json({ success: true, data: { modified: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/listings
router.get('/listings', async (req, res) => {
  try {
    const db = await getDatabase();
    const q = req.query as Query;
    const filter: Record<string, any> = {};

    if (typeof q.search === 'string' && q.search.trim()) {
      const pattern = new RegExp(escapeRegex(q.search.trim()), 'i');
      filter.$or = [{ title: { $regex: pattern } }, { description: { $regex: pattern } }];
    }
    if (q.status) {
      if (!LISTING_STATUSES.includes(q.status)) {
        return res.status(400).json({ success: false, message: 'Invalid status filter' });
      }
      filter.status = q.status;
    }
    if (q.categoryId) {
      if (!isValidId(q.categoryId)) return res.status(400).json({ success: false, message: 'Invalid category id' });
      filter.categoryId = toObjectId(q.categoryId);
    }
    if (q.condition) {
      if (!CONDITION_VALUES.includes(q.condition)) {
        return res.status(400).json({ success: false, message: 'Invalid condition filter' });
      }
      filter.condition = q.condition;
    }
    if (q.isFeatured !== undefined) filter.isFeatured = q.isFeatured === 'true';

    const sortField = ['title', 'price', 'createdAt', 'status', 'isFeatured', 'views'].includes(q.sort ?? '')
      ? (q.sort as string)
      : 'createdAt';
    const sortDir = q.order === 'asc' || q.order === '1' ? 1 : -1;
    const limit = Math.min(Number(q.limit ?? 50) || 50, 100);

    const listings: any[] = await db.collection('listings').find(filter)
      .sort({ [sortField]: sortDir } as any)
      .limit(limit)
      .toArray();

    const ref = await loadRefData(db);
    const rows = listings.map((listing) => toAdminListing(listing, ref));

    return res.json({ success: true, data: { listings: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/listings/:id
router.get('/listings/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid listing id' });
    const db = await getDatabase();
    const listing: any = await db.collection('listings').findOne({ _id: toObjectId(req.params.id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });

    const ref = await loadRefData(db);
    const row = toAdminListing(listing, ref);

    return res.json({ success: true, data: { listing: row } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/admin/listings/:id
router.patch('/listings/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid listing id' });

    const listing: any = await db.collection('listings').findOne({ _id: toObjectId(req.params.id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });

    const body = req.body as { status?: unknown; isFeatured?: unknown };
    const updates: Record<string, unknown> = {};
    let hasUpdate = false;

    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !LISTING_STATUSES.includes(body.status)) {
        return res.status(400).json({ success: false, message: 'Invalid status' });
      }
      updates.status = body.status;
      hasUpdate = true;
    }
    if (body.isFeatured !== undefined) {
      if (typeof body.isFeatured !== 'boolean') return res.status(400).json({ success: false, message: 'isFeatured must be a boolean' });
      updates.isFeatured = body.isFeatured;
      hasUpdate = true;
    }
    if (!hasUpdate) return res.status(400).json({ success: false, message: 'No valid fields were provided' });
    updates.updatedAt = new Date();

    {
      const result = await db.collection('listings').updateOne(
        { _id: listing._id },
        { $set: updates }
      );
      if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Listing not found' });
      const updated: any = await db.collection('listings').findOne({ _id: listing._id });
      const ref = await loadRefData(db);
      return res.json({ success: true, data: { listing: toAdminListing(updated, ref) } });
    }
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// DELETE /api/admin/listings/:id
router.delete('/listings/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid listing id' });

    const listing: any = await db.collection('listings').findOne({ _id: toObjectId(req.params.id) });
    if (!listing) return res.status(404).json({ success: false, message: 'Listing not found' });

    const ordersWithListing = await db.collection('orders').countDocuments({ listingId: listing._id });
    if (ordersWithListing > 0) return res.status(409).json({ success: false, message: 'Cannot delete a listing with existing orders' });

    const result = await db.collection('listings').deleteOne({ _id: listing._id });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, message: 'Listing not found' });
    return res.json({ success: true, data: { deleted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/orders
router.get('/orders', async (req, res) => {
  try {
    const db = await getDatabase();
    const q = req.query as Query;
    const filter: Record<string, any> = {};

    if (q.status) {
      if (!ORDER_STATUSES.includes(q.status)) {
        return res.status(400).json({ success: false, message: 'Invalid status filter' });
      }
      filter.status = q.status;
    }
    if (q.paymentStatus) {
      if (!PAYMENT_STATUSES.includes(q.paymentStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid payment status filter' });
      }
      filter.paymentStatus = q.paymentStatus;
    }
    if (q.dateFrom || q.dateTo) {
      const createdAt: Record<string, unknown> = {};
      if (q.dateFrom) {
        const date = new Date(q.dateFrom);
        if (Number.isNaN(date.getTime())) return res.status(400).json({ success: false, message: 'Invalid dateFrom' });
        createdAt.$gte = date;
      }
      if (q.dateTo) {
        const date = new Date(q.dateTo);
        if (Number.isNaN(date.getTime())) return res.status(400).json({ success: false, message: 'Invalid dateTo' });
        createdAt.$lte = date;
      }
      filter.createdAt = createdAt;
    }

    let orders: any[] = await db.collection('orders').find(filter).sort({ createdAt: -1 }).limit(100).toArray();

    const ref = await loadRefData(db);
    let rows = orders.map((order) => toAdminOrder(order, ref));

    if (q.search) {
      const pattern = q.search.toLowerCase();
      rows = rows.filter((row) =>
        row._id.toLowerCase().includes(pattern) ||
        (row.buyerName ?? '').toLowerCase().includes(pattern) ||
        (row.sellerName ?? '').toLowerCase().includes(pattern)
      );
    }

    return res.json({ success: true, data: { orders: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/orders/:id
router.get('/orders/:id', async (req, res) => {
  try {
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid order id' });
    const db = await getDatabase();
    const order: any = await db.collection('orders').findOne({ _id: toObjectId(req.params.id) });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });

    const buyer = await db.collection('users').findOne({ _id: order.buyerId });
    const seller = await db.collection('users').findOne({ _id: order.sellerId });
    const listing = await db.collection('listings').findOne({ _id: order.listingId });

    const row: AdminOrder = {
      _id: idToString(order._id) ?? '',
      status: asString(order.status),
      paymentStatus: asString(order.paymentStatus),
      amount: asNumber(order.amount),
      createdAt: toDate(order.createdAt),
      buyerName: buyer ? asString(buyer.name) : undefined,
      sellerName: seller ? asString(seller.name) : undefined,
      listingTitle: listing ? asString(listing.title) : undefined,
    };

    return res.json({ success: true, data: { order: row } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// PATCH /api/admin/orders/:id - admin order status update (used to handle refund requests)
// PATCH /api/admin/orders/:id - admin order status update.
// Refunds are processed through the Stripe Refund API using the stored payment
// reference; the order is only marked refunded after Stripe confirms success.
router.patch('/orders/:id', async (req: any, res: Response) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid order id' });
    const body = req.body as { status?: unknown };
    if (typeof body.status !== 'string' || !ORDER_STATUSES.includes(body.status)) {
      return res.status(400).json({ success: false, message: 'Invalid order status' });
    }

    const order: any = await db.collection('orders').findOne({ _id: toObjectId(req.params.id) });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (body.status === asString(order.status)) {
      return res.status(400).json({ success: false, message: `Order is already ${asString(order.status)}` });
    }

    const newStatus = body.status as string;

    // Refund flow: verified Stripe refund only, never DB-only.
    if (newStatus === 'refunded') {
      return handleAdminRefund(db, res, order);
    }

    if (newStatus === 'cancelled' && order.paymentStatus === 'paid') {
      return res.status(409).json({
        success: false,
        message: 'Paid orders must be refunded instead of cancelled',
      });
    }

    const now = new Date();
    const updateFields: Record<string, unknown> = { status: newStatus, updatedAt: now };

    await db.collection('orders').updateOne(
      { _id: order._id },
      { $set: updateFields }
    );

    if ((newStatus === 'refunded' || newStatus === 'cancelled') && order.listingId && ObjectId.isValid(order.listingId)) {
      const listingObjectId = new ObjectId(String(order.listingId));
      const otherActiveOrders = await db.collection('orders').countDocuments({
        listingId: listingObjectId,
        _id: { $ne: order._id },
        status: { $nin: ['cancelled', 'refunded'] },
      });
      if (otherActiveOrders === 0) {
        await db.collection('listings').updateOne(
          { _id: listingObjectId, status: 'sold' },
          { $set: { status: 'approved', updatedAt: now } }
        );
      }
    }

    const updated: any = await db.collection('orders').findOne({ _id: order._id });
    const ref = await loadRefData(db);
    return res.json({ success: true, data: { order: toAdminOrder(updated, ref) } });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Failed to update order' });
  }
});

/**
 * Process an admin-initiated refund through Stripe.
 *
 * Security rules:
 * - Only paid orders can be refunded; never unpaid/failed payments.
 * - The refund amount and Stripe reference come from server-side records,
 *   never from the client.
 * - The order is marked refunded only after Stripe confirms the refund.
 * - Idempotency key prevents duplicate refunds on retry.
 * - Refund failures leave order/payment state unchanged.
 */
async function handleAdminRefund(db: Db, res: Response, order: any): Promise<void> {
  if (order.paymentStatus !== 'paid') {
    res.status(409).json({ success: false, message: 'Only paid orders can be refunded' });
    return;
  }

  const payment = await db.collection('payments').findOne({ orderId: order._id });
  if (!payment) {
    res.status(404).json({ success: false, message: 'Payment record not found' });
    return;
  }
  if (asString(payment.status) === 'refunded' || payment.refundId) {
    res.status(409).json({ success: false, message: 'Order is already refunded' });
    return;
  }
  if (typeof payment.transactionId !== 'string' || !payment.transactionId) {
    res.status(400).json({ success: false, message: 'Payment has no Stripe reference' });
    return;
  }

  // Idempotency key derived from the order id keeps retries safe.
  const idempotencyKey = `bechedaw-refund-${order._id.toString()}`;

  // Resolve the PaymentIntent from the stored Stripe Checkout Session.
  const paymentIntent = await getCheckoutSessionPaymentIntent(payment.transactionId);
  if (!paymentIntent) {
    res.status(502).json({ success: false, message: 'Could not verify Stripe payment session' });
    return;
  }

  // Call Stripe Refund API. Nothing is marked refunded until Stripe confirms.
  const refund = await createRefund(paymentIntent, idempotencyKey);
  if (!refund || refund.status !== 'succeeded') {
    res.status(502).json({ success: false, message: 'Stripe refund did not succeed' });
    return;
  }

  const now = new Date();
  const refundAmount =
    typeof refund.amount === 'number' && refund.amount > 0 ? refund.amount : Number(order.amount) || 0;

  // Persist refund details from server-side / Stripe values only.
  await db.collection('payments').updateOne(
    { _id: payment._id },
    {
      $set: {
        status: 'refunded',
        refundId: refund.id,
        refundAmount,
        refundStatus: refund.status,
        refundedAt: now,
        updatedAt: now,
        gatewayResponse: {
          ...(payment.gatewayResponse || {}),
          refundId: refund.id,
          refundAmount,
          refundStatus: refund.status,
          refundedAt: now.toISOString(),
        },
      },
    }
  );

  // Mark the order refunded only after Stripe confirms success.
  await db.collection('orders').updateOne(
    { _id: order._id },
    { $set: { status: 'refunded', paymentStatus: 'refunded', updatedAt: now } }
  );

  // Restore the listing to approved when no other active orders remain.
  if (order.listingId && ObjectId.isValid(order.listingId)) {
    const listingObjectId = new ObjectId(String(order.listingId));
    const otherActiveOrders = await db.collection('orders').countDocuments({
      listingId: listingObjectId,
      _id: { $ne: order._id },
      status: { $nin: ['cancelled', 'refunded'] },
    });
    if (otherActiveOrders === 0) {
      await db.collection('listings').updateOne(
        { _id: listingObjectId, status: 'sold' },
        { $set: { status: 'approved', updatedAt: now } }
      );
    }
  }

  // Notify the buyer (server-determined recipient). Never fail the refund on
  // notification error.
  try {
    const buyerId = String(order.buyerId);
    await createNotification({
      userId: buyerId,
      type: 'refund_successful',
      title: 'Order refunded',
      message: `Your order (${String(order.amount)}) has been refunded.`,
      link: `/orders/${order._id.toString()}`,
    });
  } catch {
    // Notification failure must not roll back a successful refund.
  }

  const updated: any = await db.collection('orders').findOne({ _id: order._id });
  const ref = await loadRefData(db);
  res.json({ success: true, data: { order: toAdminOrder(updated, ref), refundId: refund.id } });
}

// GET /api/admin/transactions
router.get('/transactions', async (req, res) => {
  try {
    const db = await getDatabase();
    const payments: any[] = await db.collection('payments').find({}).limit(100).toArray();

    const rows = await Promise.all(payments.map(async (payment) => {
      const order: any = await db.collection('orders').findOne({ _id: payment.orderId });
      const buyer = order ? await db.collection('users').findOne({ _id: order.buyerId }) : null;
      const seller = order ? await db.collection('users').findOne({ _id: order.sellerId }) : null;

      return {
        _id: idToString(payment._id) ?? '',
        transactionId: asString(payment.transactionId),
        amount: asNumber(payment.amount),
        method: asString(payment.method),
        status: asString(payment.status),
        orderId: idToString(payment.orderId) ?? '',
        buyerName: buyer ? asString(buyer.name) : undefined,
        sellerName: seller ? asString(seller.name) : undefined,
      } as AdminTransaction;
    }));

    return res.json({ success: true, data: { transactions: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// GET /api/admin/reviews
router.get('/reviews', async (req, res) => {
  try {
    const db = await getDatabase();
    const reviews: any[] = await db.collection('reviews').find({}).limit(100).toArray();

    const rows = await Promise.all(reviews.map(async (review) => {
      const order: any = await db.collection('orders').findOne({ _id: review.orderId });
      const listing = order ? await db.collection('listings').findOne({ _id: order.listingId }) : null;
      const reviewer = await db.collection('users').findOne({ _id: review.reviewerId });

      return {
        _id: idToString(review._id) ?? '',
        rating: asNumber(review.rating),
        comment: asString(review.comment),
        createdAt: toDate(review.createdAt),
        orderId: idToString(review.orderId) ?? '',
        listingTitle: listing ? asString(listing.title) : undefined,
        reviewerName: reviewer ? asString(reviewer.name) : undefined,
      } as AdminReview;
    }));

    return res.json({ success: true, data: { reviews: rows } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

// DELETE /api/admin/reviews/:id
router.delete('/reviews/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    if (!isValidId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid review id' });

    const result = await db.collection('reviews').deleteOne({ _id: toObjectId(req.params.id) });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, message: 'Review not found' });
    return res.json({ success: true, data: { deleted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
