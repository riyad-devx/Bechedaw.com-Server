import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import authMiddleware, { requireAdmin } from '../../middleware/auth';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const db = await getDatabase();
    const categories = await db.collection('categories').find({}).toArray();
    return res.json({ success: true, data: { categories } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const db = await getDatabase();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, message: 'Invalid category id' });
    const category = await db.collection('categories').findOne({ _id: new ObjectId(id) });
    if (!category) return res.status(404).json({ success: false, message: 'Category not found' });
    return res.json({ success: true, data: { category } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.post('/', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { name, description, image, isActive = true } = req.body as {
      name?: unknown; description?: unknown; image?: unknown; isActive?: unknown;
    };
    if (typeof name !== 'string' || !name.trim() || typeof description !== 'string' ||
        typeof image !== 'string' || typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Name, description, image, and active status are required' });
    }
    const category = {
      name: name.trim(),
      description: description.trim(),
      image: image.trim(),
      isActive,
      createdAt: new Date(),
    };
    const db = await getDatabase();
    const result = await db.collection('categories').insertOne(category);
    return res.status(201).json({ success: true, data: { category: { ...category, _id: result.insertedId } } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.patch('/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, message: 'Invalid category id' });
    const updates: Record<string, unknown> = {};
    const body = req.body as Record<string, unknown>;
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) return res.status(400).json({ success: false, message: 'Name must be a non-empty string' });
      updates.name = body.name.trim();
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string') return res.status(400).json({ success: false, message: 'Description must be a string' });
      updates.description = body.description.trim();
    }
    if (body.image !== undefined) {
      if (typeof body.image !== 'string') return res.status(400).json({ success: false, message: 'Image must be a string' });
      updates.image = body.image.trim();
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') return res.status(400).json({ success: false, message: 'Active status must be a boolean' });
      updates.isActive = body.isActive;
    }
    if (Object.keys(updates).length === 0) return res.status(400).json({ success: false, message: 'No category fields were provided' });
    const db = await getDatabase();
    const result = await db.collection('categories').updateOne({ _id: new ObjectId(id) }, { $set: updates });
    if (result.matchedCount === 0) return res.status(404).json({ success: false, message: 'Category not found' });
    const category = await db.collection('categories').findOne({ _id: new ObjectId(id) });
    return res.json({ success: true, data: { category } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

router.delete('/:id', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) return res.status(400).json({ success: false, message: 'Invalid category id' });
    const db = await getDatabase();
    const categoryId = new ObjectId(id);
    const listingsUsingCategory = await db.collection('listings').countDocuments({ categoryId });
    if (listingsUsingCategory > 0) {
      return res.status(409).json({ success: false, message: 'Cannot delete a category used by existing listings.' });
    }
    const result = await db.collection('categories').deleteOne({ _id: categoryId });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, message: 'Category not found' });
    return res.json({ success: true, data: { deleted: true } });
  } catch (e) {
    return res.status(500).json({ success: false, message: (e as Error).message });
  }
});

export default router;
