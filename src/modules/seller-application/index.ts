import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase, getMongoClient } from '../../config/db';

const router = Router();

router.get('/me', async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    const applications = await (await getDatabase())
      .collection('sellerApplications')
      .find({ userId: new ObjectId(userId) })
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ success: true, data: { applications } });
  } catch (error) {
    return res.status(500).json({ success: false, message: (error as Error).message });
  }
});

router.get('/', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }
    const status = req.query.status;
    if (status !== undefined && !['pending', 'approved', 'rejected'].includes(String(status))) {
      return res.status(400).json({ success: false, message: 'Invalid application status' });
    }
    const filter = status ? { status: String(status) } : {};
    const applications = await (await getDatabase())
      .collection('sellerApplications')
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray();
    return res.json({ success: true, data: { applications } });
  } catch (error) {
    return res.status(500).json({ success: false, message: (error as Error).message });
  }
});

router.post('/', async (req, res) => {
  try {
    const userId = req.user?.id;
    if (!userId || !ObjectId.isValid(userId)) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }
    const { businessName, businessDescription, nidOrDocument } = req.body as {
      businessName?: unknown;
      businessDescription?: unknown;
      nidOrDocument?: unknown;
    };
    if (typeof businessName !== 'string' || !businessName.trim() || businessName.trim().length > 120 ||
        typeof businessDescription !== 'string' || !businessDescription.trim() || businessDescription.trim().length > 1000 ||
        typeof nidOrDocument !== 'string' || !nidOrDocument.trim() || nidOrDocument.trim().length > 500) {
      return res.status(400).json({
        success: false,
        message: 'Business name (max 120), description (max 1000), and supporting document (max 500) are required',
      });
    }

    const db = await getDatabase();
    const userObjectId = new ObjectId(userId);
    const existingUser = await db.collection('users').findOne({ _id: userObjectId });
    if (!existingUser) return res.status(404).json({ success: false, message: 'User not found' });
    if (existingUser.role === 'seller' && existingUser.sellerStatus === 'approved') {
      return res.status(409).json({ success: false, message: 'Seller account is already approved' });
    }
    const pendingApplication = await db.collection('sellerApplications').findOne({ userId: userObjectId, status: 'pending' });
    if (pendingApplication) return res.status(409).json({ success: false, message: 'A seller application is already pending' });

    const client = await getMongoClient();
    const session = client.startSession();
    let application: Record<string, unknown> | null = null;
    try {
      await session.withTransaction(async () => {
        const now = new Date();
        application = {
          userId: userObjectId,
          businessName: businessName.trim(),
          businessDescription: businessDescription.trim(),
          nidOrDocument: nidOrDocument.trim(),
          status: 'pending',
          reviewedBy: null,
          reviewedAt: null,
          createdAt: now,
        };
        const result = await db.collection('sellerApplications').insertOne(application, { session });
        application._id = result.insertedId;
        await db.collection('users').updateOne(
          { _id: userObjectId },
          { $set: { role: 'seller', sellerStatus: 'pending', businessName: businessName.trim(), businessDescription: businessDescription.trim(), updatedAt: now } },
          { session },
        );
      });
    } finally {
      await session.endSession();
    }
    return res.status(201).json({ success: true, data: { application } });
  } catch (error) {
    return res.status(500).json({ success: false, message: (error as Error).message });
  }
});

router.patch('/:id/review', async (req, res) => {
  try {
    const reviewerId = req.user?.id;
    if (!reviewerId || req.user?.role !== 'admin') {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }
    if (!ObjectId.isValid(reviewerId) || !ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid application or reviewer id' });
    }
    const { status } = req.body as { status?: unknown };
    if (status !== 'approved' && status !== 'rejected') {
      return res.status(400).json({ success: false, message: 'Review status must be approved or rejected' });
    }

    const db = await getDatabase();
    const client = await getMongoClient();
    const session = client.startSession();
    let reviewed = false;
    try {
      await session.withTransaction(async () => {
        const application = await db.collection('sellerApplications').findOne(
          { _id: new ObjectId(req.params.id), status: 'pending' },
          { session },
        );
        if (!application) return;
        const now = new Date();
        await db.collection('sellerApplications').updateOne(
          { _id: application._id, status: 'pending' },
          { $set: { status, reviewedBy: new ObjectId(reviewerId), reviewedAt: now } },
          { session },
        );
        const applicant = await db.collection('users').findOne({ _id: application.userId }, { session });
        if (!applicant) throw new Error('Applicant user record not found');
        const userUpdate = status === 'approved'
          ? { role: 'seller', sellerStatus: 'approved' }
          : applicant.role === 'seller'
            ? { role: 'seller', sellerStatus: 'rejected' }
            : { role: 'user', sellerStatus: null };
        await db.collection('users').updateOne(
          { _id: application.userId },
          { $set: { ...userUpdate, updatedAt: now } },
          { session },
        );
        reviewed = true;
      });
    } finally {
      await session.endSession();
    }
    if (!reviewed) return res.status(404).json({ success: false, message: 'Pending application not found' });
    const application = await db.collection('sellerApplications').findOne({ _id: new ObjectId(req.params.id) });
    return res.json({ success: true, data: { application } });
  } catch (error) {
    return res.status(500).json({ success: false, message: (error as Error).message });
  }
});

export default router;
