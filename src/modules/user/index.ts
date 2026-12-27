import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';

const router = Router();

router.get('/profile', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id: userId } = req.user as { id: string };
    if (!userId) return res.status(401).json({ success: false, message: 'Unauthorized' });
    const user = await db.collection('users').findOne({ _id: new ObjectId(userId) });
    if (!user) return res.status(404).json({ success: false, message: 'User not found' });
    const profile = {
      businessName: typeof user.businessName === 'string' ? user.businessName : '',
      businessDescription:
        typeof user.businessDescription === 'string' ? user.businessDescription : '',
      contactInfo: typeof user.contactInfo === 'string' ? user.contactInfo : '',
      image: typeof user.profileImage === 'string' ? user.profileImage : '',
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

export default router;
