const path = require('node:path');
const { MongoClient, ObjectId } = require('mongodb');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const uri = process.env.MONGODB_URI;
if (!uri) throw new Error('MONGODB_URI environment variable is not set');

async function migrate() {
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db('Bechedaw');
    const sourceExists = await db.listCollections({ name: 'user' }, { nameOnly: true }).hasNext();
    const targetExists = await db.listCollections({ name: 'users' }, { nameOnly: true }).hasNext();
    if (!sourceExists) {
      throw new Error('Expected source collection user; migration stopped without changes.');
    }

    const source = db.collection('user');
    const users = await source.find({}).toArray();
    if (targetExists && await db.collection('users').countDocuments() > 0) {
      throw new Error('Target collection users already contains records; migration stopped without changes.');
    }
    if (users.some((user) => !ObjectId.isValid(user._id) || !user.email || !user.name)) {
      throw new Error('A user record is missing a required identity field; migration stopped without changes.');
    }
    if (users.some((user) => !['admin', 'user', 'seller'].includes(user.role ?? 'user'))) {
      throw new Error('A user has an unsupported role; migration stopped without changes.');
    }

    for (const collectionName of ['account', 'session']) {
      const dangling = await db.collection(collectionName).countDocuments({ userId: { $nin: users.map((user) => user._id) } });
      if (dangling > 0) throw new Error(`Found ${dangling} ${collectionName} records without a matching user; migration stopped.`);
    }

    // Better Auth may create the newly mapped collection before this one-time
    // migration. Only replace it when it is confirmed empty.
    await source.rename('users', { dropTarget: targetExists });
    const target = db.collection('users');
    for (const user of users) {
      const sellerStatus = ['pending', 'approved', 'rejected'].includes(user.sellerStatus)
        ? user.sellerStatus
        : null;
      await target.updateOne(
        { _id: user._id },
        {
          $set: {
            profileImage: user.image ?? user.profileImage ?? null,
            phone: typeof user.phone === 'string' ? user.phone : '',
            address: typeof user.address === 'string' ? user.address : '',
            role: user.role ?? 'user',
            sellerStatus,
            businessName: typeof user.businessName === 'string' ? user.businessName : '',
            businessDescription: typeof user.businessDescription === 'string' ? user.businessDescription : '',
            isBanned: typeof user.isBanned === 'boolean' ? user.isBanned : false,
            wishlist: Array.isArray(user.wishlist) ? user.wishlist : [],
          },
          $unset: { image: '' },
        },
      );
    }

    const afterCount = await target.countDocuments();
    const danglingAccountRefs = await db.collection('account').countDocuments({ userId: { $nin: await target.distinct('_id') } });
    const danglingSessionRefs = await db.collection('session').countDocuments({ userId: { $nin: await target.distinct('_id') } });
    if (afterCount !== users.length || danglingAccountRefs || danglingSessionRefs) {
      throw new Error('Post-migration verification failed; user documents were preserved but the result needs review.');
    }

    console.log(JSON.stringify({ renamedCollection: true, usersBefore: users.length, usersAfter: afterCount, accountReferencesValid: true, sessionReferencesValid: true }));
  } finally {
    await client.close();
  }
}

migrate().catch((error) => {
  console.error(JSON.stringify({
    message: 'User collection migration failed; no credentials or stored values were printed.',
    errorName: error?.name,
    errorCode: error?.code,
  }));
  process.exitCode = 1;
});
