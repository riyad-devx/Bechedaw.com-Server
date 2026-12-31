import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import authMiddleware from '../../middleware/auth';

const router = Router();

// Notification types the server may emit. Never trust a client-supplied type.
export type NotificationType =
  | 'listing_approved'
  | 'listing_rejected'
  | 'seller_application_approved'
  | 'seller_application_rejected'
  | 'new_paid_order'
  | 'payment_successful'
  | 'order_status_updated'
  | 'refund_successful';

const VALID_NOTIFICATION_TYPES: NotificationType[] = [
  'listing_approved',
  'listing_rejected',
  'seller_application_approved',
  'seller_application_rejected',
  'new_paid_order',
  'payment_successful',
  'order_status_updated',
  'refund_successful',
];

const MAX_TITLE_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 500;
const MAX_LINK_LENGTH = 500;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function isValidObjectId(value: unknown): value is string {
  return typeof value === 'string' && ObjectId.isValid(value);
}

function sanitizeString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

/**
 * Server-side notification creator. Only call this from trusted server events
 * after the underlying action (listing approval, payment, etc.) has succeeded.
 * Recipient is always derived from authenticated/database records, never from
 * client input. Returns the inserted notification or null on validation failure.
 */
export async function createNotification(input: {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  link?: string | null;
}): Promise<{ _id: ObjectId } | null> {
  const userId = sanitizeString(input.userId, 24);
  const type = sanitizeString(input.type, 40);
  const title = sanitizeString(input.title, MAX_TITLE_LENGTH);
  const message = sanitizeString(input.message, MAX_MESSAGE_LENGTH);
  const link = input.link === undefined || input.link === null ? null : sanitizeString(input.link, MAX_LINK_LENGTH);

  if (!userId || !ObjectId.isValid(userId)) return null;
  if (!type || !VALID_NOTIFICATION_TYPES.includes(type as NotificationType)) return null;
  if (!title || !message) return null;

  const now = new Date();
  const notification = {
    _id: new ObjectId(),
    userId: new ObjectId(userId),
    type,
    title,
    message,
    link: link ?? null,
    read: false,
    createdAt: now,
    updatedAt: now,
  };

  try {
    const result = await (await getDatabase()).collection('notifications').insertOne(notification);
    return { _id: result.insertedId };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// GET /notifications - cursor-paginated, unread-only optional.
// Only notifications belonging to the authenticated caller are returned.
router.get('/', authMiddleware, async (req, res) => {
  try {
    const db = await getDatabase();
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const rawLimit = req.query.limit;
    const limit =
      typeof rawLimit === 'string' && Number.isFinite(Number(rawLimit))
        ? Math.min(Math.max(Number(rawLimit), 1), MAX_LIMIT)
        : DEFAULT_LIMIT;
    const unreadOnly = req.query.unreadOnly === 'true';
    const cursor = typeof req.query.cursor === 'string' && req.query.cursor ? req.query.cursor : null;

    const filter: Record<string, unknown> = { userId: new ObjectId(userId) };
    if (unreadOnly) filter.read = false;
    if (cursor) {
      if (!ObjectId.isValid(cursor)) {
        return res.status(400).json({ success: false, message: 'Invalid cursor' });
      }
      filter._id = { $lt: new ObjectId(cursor) };
    }

    const [notifications, unreadCount] = await Promise.all([
      db
        .collection('notifications')
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .toArray(),
      db.collection('notifications').countDocuments({ userId: new ObjectId(userId), read: false }),
    ]);

    const hasMore = notifications.length > limit;
    const page = hasMore ? notifications.slice(0, limit) : notifications;
    const nextCursor = hasMore ? page[page.length - 1]?._id?.toString() : null;

    return res.json({
      success: true,
      data: {
        notifications: page.map((n) => ({
          id: n._id.toString(),
          type: n.type,
          title: n.title,
          message: n.message,
          link: n.link ?? null,
          read: Boolean(n.read),
          createdAt: n.createdAt,
        })),
        unreadCount,
        nextCursor,
        hasMore,
      },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Failed to load notifications' });
  }
});

// PATCH /notifications/:id/read - mark a single notification as read (ownership enforced).
router.patch('/:id/read', authMiddleware, async (req, res) => {
  try {
    const db = await getDatabase();
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid notification id' });
    }

    const notification = await db.collection('notifications').findOne({
      _id: new ObjectId(req.params.id),
      userId: new ObjectId(userId),
    });
    if (!notification) {
      return res.status(404).json({ success: false, message: 'Notification not found' });
    }

    if (!notification.read) {
      await db.collection('notifications').updateOne(
        { _id: new ObjectId(req.params.id) },
        { $set: { read: true, updatedAt: new Date() } }
      );
    }

    const unreadCount = await db.collection('notifications').countDocuments({
      userId: new ObjectId(userId),
      read: false,
    });

    return res.json({
      success: true,
      data: { id: req.params.id, read: true, unreadCount },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Failed to mark notification as read' });
  }
});

// POST /notifications/read-all - mark all of the caller's unread notifications as read.
router.post('/read-all', authMiddleware, async (req, res) => {
  try {
    const db = await getDatabase();
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    const result = await db.collection('notifications').updateMany(
      { userId: new ObjectId(userId), read: false },
      { $set: { read: true, updatedAt: new Date() } }
    );

    const unreadCount = await db.collection('notifications').countDocuments({
      userId: new ObjectId(userId),
      read: false,
    });

    return res.json({
      success: true,
      data: { modified: result.modifiedCount, unreadCount },
    });
  } catch (e) {
    return res.status(500).json({ success: false, message: 'Failed to mark notifications as read' });
  }
});

export default router;
