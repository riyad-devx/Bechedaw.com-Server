import type { Db, Document } from 'mongodb';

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

export async function ensureDatabaseSchema(db: Db): Promise<void> {
  for (const [name, validator] of Object.entries(collectionValidators)) {
    await ensureValidatedCollection(db, name, validator);
  }

  const userIndexes = await db.collection('users').listIndexes().toArray();
  if (!userIndexes.some((index) => index.key.email === 1 && index.unique === true)) {
    await db.collection('users').createIndex({ email: 1 }, { name: 'users_email_uidx', unique: true });
  }

  await Promise.all([
    db.collection('users').createIndex({ role: 1, sellerStatus: 1 }, { name: 'users_role_seller_status_idx' }),
    db.collection('categories').createIndex({ isActive: 1, name: 1 }, { name: 'categories_active_name_idx' }),
    db.collection('listings').createIndex({ sellerId: 1, createdAt: -1 }, { name: 'listings_seller_created_idx' }),
    db.collection('listings').createIndex({ categoryId: 1, status: 1, createdAt: -1 }, { name: 'listings_category_status_created_idx' }),
    db.collection('listings').createIndex({ status: 1, isFeatured: -1, createdAt: -1 }, { name: 'listings_status_featured_created_idx' }),
    db.collection('orders').createIndex({ buyerId: 1, createdAt: -1 }, { name: 'orders_buyer_created_idx' }),
    db.collection('orders').createIndex({ sellerId: 1, createdAt: -1 }, { name: 'orders_seller_created_idx' }),
    db.collection('orders').createIndex({ listingId: 1 }, { name: 'orders_listing_idx' }),
    db.collection('payments').createIndex({ transactionId: 1 }, { name: 'payments_transaction_uidx', unique: true }),
    db.collection('payments').createIndex({ orderId: 1 }, { name: 'payments_order_idx' }),
    db.collection('reviews').createIndex({ orderId: 1 }, { name: 'reviews_order_uidx', unique: true }),
    db.collection('reviews').createIndex({ sellerId: 1, createdAt: -1 }, { name: 'reviews_seller_created_idx' }),
    db.collection('sellerApplications').createIndex({ userId: 1, status: 1 }, { name: 'seller_applications_user_status_idx' }),
    db.collection('sellerApplications').createIndex({ status: 1, createdAt: -1 }, { name: 'seller_applications_status_created_idx' }),
  ]);
}
