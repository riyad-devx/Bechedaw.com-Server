import type { Db, Document, IndexSpecification } from 'mongodb';

const numericBsonTypes = ['int', 'long', 'double', 'decimal'];
const objectIdReference = { bsonType: 'objectId' };
const dateField = { bsonType: 'date' };

const collectionValidators: Record<string, Document> = {
  users: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'name', 'email', 'emailVerified', 'profileImage', 'phone', 'address', 'role',
        'sellerStatus', 'businessName', 'businessDescription', 'isBanned', 'wishlist',
        'createdAt', 'updatedAt',
      ],
      properties: {
        name: { bsonType: 'string' },
        email: { bsonType: 'string' },
        emailVerified: { bsonType: 'bool' },
        profileImage: { bsonType: ['string', 'null'] },
        phone: { bsonType: ['string', 'null'] },
        address: { bsonType: ['string', 'null'] },
        role: { enum: ['admin', 'user', 'seller'] },
        sellerStatus: { bsonType: ['string', 'null'], enum: ['pending', 'approved', 'rejected', null] },
        businessName: { bsonType: ['string', 'null'] },
        businessDescription: { bsonType: ['string', 'null'] },
        isBanned: { bsonType: 'bool' },
        wishlist: { bsonType: 'array', items: objectIdReference },
        createdAt: dateField,
        updatedAt: dateField,
      },
    },
  },
  categories: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['name', 'description', 'image', 'isActive', 'createdAt'],
      properties: {
        name: { bsonType: 'string' },
        description: { bsonType: 'string' },
        image: { bsonType: 'string' },
        isActive: { bsonType: 'bool' },
        createdAt: dateField,
      },
    },
  },
  listings: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'title', 'description', 'images', 'price', 'categoryId', 'condition',
        'location', 'sellerId', 'status', 'isFeatured', 'views', 'createdAt', 'updatedAt',
      ],
      properties: {
        title: { bsonType: 'string' },
        description: { bsonType: 'string' },
        images: { bsonType: 'array', items: { bsonType: 'string' } },
        price: { bsonType: numericBsonTypes, minimum: 0 },
        categoryId: objectIdReference,
        condition: { enum: ['new', 'like-new', 'used', 'refurbished'] },
        location: { bsonType: 'string' },
        sellerId: objectIdReference,
        status: { enum: ['pending', 'approved', 'rejected', 'sold', 'active'] },
        isFeatured: { bsonType: 'bool' },
        views: { bsonType: numericBsonTypes, minimum: 0 },
        createdAt: dateField,
        updatedAt: dateField,
      },
    },
  },
  orders: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'buyerId', 'sellerId', 'listingId', 'amount', 'status', 'paymentStatus',
        'shippingAddress', 'createdAt', 'updatedAt',
      ],
      properties: {
        buyerId: objectIdReference,
        sellerId: objectIdReference,
        listingId: objectIdReference,
        amount: { bsonType: numericBsonTypes, minimum: 0 },
        status: { enum: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled', 'refunded'] },
        paymentStatus: { enum: ['unpaid', 'paid', 'failed', 'refunded'] },
        shippingAddress: { bsonType: 'string' },
        createdAt: dateField,
        updatedAt: dateField,
      },
    },
  },
  payments: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['orderId', 'transactionId', 'amount', 'method', 'status', 'gatewayResponse', 'createdAt'],
      properties: {
        orderId: objectIdReference,
        transactionId: { bsonType: 'string', minLength: 1 },
        amount: { bsonType: numericBsonTypes, minimum: 0 },
        method: { bsonType: 'string' },
        status: { enum: ['pending', 'paid', 'failed', 'refunded'] },
        gatewayResponse: {},
        createdAt: dateField,
      },
    },
  },
  reviews: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['orderId', 'reviewerId', 'sellerId', 'listingId', 'rating', 'comment', 'createdAt'],
      properties: {
        orderId: objectIdReference,
        reviewerId: objectIdReference,
        sellerId: objectIdReference,
        listingId: objectIdReference,
        rating: { bsonType: ['int', 'long'], minimum: 1, maximum: 5 },
        comment: { bsonType: 'string' },
        createdAt: dateField,
      },
    },
  },
  sellerApplications: {
    $jsonSchema: {
      bsonType: 'object',
      required: [
        'userId', 'businessName', 'businessDescription', 'nidOrDocument',
        'status', 'reviewedBy', 'reviewedAt', 'createdAt',
      ],
      properties: {
        userId: objectIdReference,
        businessName: { bsonType: 'string' },
        businessDescription: { bsonType: 'string' },
        nidOrDocument: { bsonType: 'string' },
        status: { enum: ['pending', 'approved', 'rejected'] },
        reviewedBy: { bsonType: ['objectId', 'null'] },
        reviewedAt: { bsonType: ['date', 'null'] },
        createdAt: dateField,
      },
    },
  },
  notifications: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['userId', 'type', 'title', 'message', 'read', 'createdAt'],
      properties: {
        userId: objectIdReference,
        type: {
          bsonType: 'string',
          enum: [
            'listing_approved',
            'listing_rejected',
            'seller_application_approved',
            'seller_application_rejected',
            'new_paid_order',
            'payment_successful',
            'order_status_updated',
            'refund_successful',
          ],
        },
        title: { bsonType: 'string', maxLength: 120 },
        message: { bsonType: 'string', maxLength: 500 },
        link: { bsonType: ['string', 'null'], maxLength: 500 },
        read: { bsonType: 'bool' },
        createdAt: dateField,
        updatedAt: dateField,
      },
    },
  },
  rateLimits: {
    $jsonSchema: {
      bsonType: 'object',
      required: ['key', 'windowStart', 'count', 'expiresAt'],
      properties: {
        key: { bsonType: 'string' },
        windowStart: { bsonType: 'number' },
        count: { bsonType: 'number' },
        expiresAt: dateField,
      },
    },
  },
};

async function ensureValidatedCollection(db: Db, name: string, validator: Document) {
  const existing = await db.listCollections({ name }, { nameOnly: false }).next();
  if (!existing) {
    await db.createCollection(name, {
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
    return;
  }

  if (!existing.options?.validator) {
    await db.command({
      collMod: name,
      validator,
      validationLevel: 'strict',
      validationAction: 'error',
    });
  }
}

/**
 * Create an index without crashing startup if it cannot be built (for example,
 * because existing production data violates a new uniqueness constraint).
 * Failures are logged and treated as non-fatal deployment-configuration issues
 * to be resolved via a documented migration.
 */
async function safeCreateIndex(db: Db, collection: string, keys: IndexSpecification, options: Record<string, unknown>): Promise<void> {
  try {
    await db.collection(collection).createIndex(keys, options);
  } catch (error) {
    console.error(
      `[schema] could not create index ${options.name ?? String(options)} on ${collection}:`,
      error instanceof Error ? error.message : String(error)
    );
  }
}

export async function ensureDatabaseSchema(db: Db): Promise<void> {
  for (const [name, validator] of Object.entries(collectionValidators)) {
    await ensureValidatedCollection(db, name, validator);
  }

  await Promise.all([
    safeCreateIndex(db, 'users', { role: 1, sellerStatus: 1 }, { name: 'users_role_seller_status_idx' }),
    safeCreateIndex(db, 'categories', { isActive: 1, name: 1 }, { name: 'categories_active_name_idx' }),
    // Case-insensitive unique category name so admins cannot create "Books" and "books".
    safeCreateIndex(db, 'categories', { name: 1 }, { name: 'categories_name_uidx', unique: true, collation: { locale: 'en', strength: 2 } }),
    safeCreateIndex(db, 'listings', { sellerId: 1, createdAt: -1 }, { name: 'listings_seller_created_idx' }),
    safeCreateIndex(db, 'listings', { categoryId: 1, status: 1, createdAt: -1 }, { name: 'listings_category_status_created_idx' }),
    safeCreateIndex(db, 'listings', { status: 1, isFeatured: -1, createdAt: -1 }, { name: 'listings_status_featured_created_idx' }),
    safeCreateIndex(db, 'orders', { buyerId: 1, createdAt: -1 }, { name: 'orders_buyer_created_idx' }),
    safeCreateIndex(db, 'orders', { sellerId: 1, createdAt: -1 }, { name: 'orders_seller_created_idx' }),
    safeCreateIndex(db, 'orders', { listingId: 1 }, { name: 'orders_listing_idx' }),
    safeCreateIndex(db, 'payments', { transactionId: 1 }, { name: 'payments_transaction_uidx', unique: true }),
    safeCreateIndex(db, 'payments', { orderId: 1 }, { name: 'payments_order_idx' }),
    safeCreateIndex(db, 'reviews', { orderId: 1 }, { name: 'reviews_order_uidx', unique: true }),
    safeCreateIndex(db, 'reviews', { sellerId: 1, createdAt: -1 }, { name: 'reviews_seller_created_idx' }),
    // Only one pending seller application per user at a time.
    safeCreateIndex(db, 'sellerApplications', { userId: 1, status: 1 }, { name: 'seller_applications_user_status_idx', unique: true, partialFilterExpression: { status: 'pending' } }),
    safeCreateIndex(db, 'sellerApplications', { status: 1, createdAt: -1 }, { name: 'seller_applications_status_created_idx' }),
    safeCreateIndex(db, 'notifications', { userId: 1, createdAt: -1 }, { name: 'notifications_user_created_idx' }),
    safeCreateIndex(db, 'notifications', { userId: 1, read: 1 }, { name: 'notifications_user_read_idx' }),
    // TTL index so stale rate-limit windows are reclaimed automatically.
    safeCreateIndex(db, 'rateLimits', { expiresAt: 1 }, { name: 'rateLimits_expires_ttl', expireAfterSeconds: 0 }),
  ]);
}
