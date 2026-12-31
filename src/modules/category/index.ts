import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { getDatabase } from '../../config/db';
import authMiddleware, { requireAdmin } from '../../middleware/auth';

const router = Router();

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

router.get('/', async (req, res) => {
  try {
    const db = await getDatabase();
    // Admins need to see inactive categories for management; the public sees
    // only active categories (legacy records without isActive stay visible).
    const filter = req.user?.role === 'admin' ? {} : { isActive: { $ne: false } };
    const categories = await db.collection('categories').find(filter).sort({ name: 1 }).toArray();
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
    if (req.user?.role !== 'admin' && category.isActive === false) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }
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
    if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 ||
        typeof description !== 'string' || description.trim().length > 500 ||
        typeof image !== 'string' || image.trim().length > 500 ||
        typeof isActive !== 'boolean') {
      return res.status(400).json({
        success: false,
        message: 'Name (max 100), description (max 500), image (max 500), and active status are required',
      });
    }
    const imageValue = image.trim();
    if (imageValue && !isValidHttpUrl(imageValue)) {
      return res.status(400).json({ success: false, message: 'Image must be a valid http(s) URL' });
    }
    const db = await getDatabase();
    const trimmedName = name.trim();
    const duplicate = await db.collection('categories').findOne({
      name: { $regex: new RegExp(`^${escapeRegex(trimmedName)}$`, 'i') },
    });
    if (duplicate) {
      return res.status(409).json({ success: false, message: 'A category with this name already exists' });
    }
    const category = {
      name: trimmedName,
      description: description.trim(),
      image: imageValue,
      isActive,
      createdAt: new Date(),
    };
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
      if (typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 100) {
        return res.status(400).json({ success: false, message: 'Name must be 1-100 characters' });
      }
      updates.name = body.name.trim();
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.trim().length > 500) {
        return res.status(400).json({ success: false, message: 'Description must be at most 500 characters' });
      }
      updates.description = body.description.trim();
    }
    if (body.image !== undefined) {
      if (typeof body.image !== 'string' || body.image.trim().length > 500) {
        return res.status(400).json({ success: false, message: 'Image must be at most 500 characters' });
      }
      const imageValue = body.image.trim();
      if (imageValue && !isValidHttpUrl(imageValue)) {
        return res.status(400).json({ success: false, message: 'Image must be a valid http(s) URL' });
      }
      updates.image = imageValue;
    }
    if (body.isActive !== undefined) {
      if (typeof body.isActive !== 'boolean') return res.status(400).json({ success: false, message: 'Active status must be a boolean' });
      updates.isActive = body.isActive;
    }
    if (Object.keys(updates).length === 0) return res.status(400).json({ success: false, message: 'No category fields were provided' });
    const db = await getDatabase();
    if (typeof updates.name === 'string') {
      const duplicate = await db.collection('categories').findOne({
        _id: { $ne: new ObjectId(id) },
        name: { $regex: new RegExp(`^${escapeRegex(updates.name)}$`, 'i') },
      });
      if (duplicate) {
        return res.status(409).json({ success: false, message: 'A category with this name already exists' });
      }
    }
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
