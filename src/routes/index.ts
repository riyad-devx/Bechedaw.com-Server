import { Router } from 'express';
import authMiddleware, { optionalAuthMiddleware } from '../middleware/auth';
import userRoute from '../modules/user';
import categoryRoute from '../modules/category';
import listingRoute from '../modules/listing';
import orderRoute from '../modules/order';
import paymentRoute, { paymentWebhook } from '../modules/payment';
import reviewRoute from '../modules/review';
import sellerApplicationRoute from '../modules/seller-application';
import sellerReviewRoute from '../modules/seller-reviews';
import adminRoute from '../modules/admin';
import assistantRoute from '../modules/assistant';
import notificationRoute from '../modules/notifications';

const router = Router();

// Apply auth middleware to user and order routes (protects owner operations)
// Stripe webhook must remain public and is signature-verified inside its handler.
router.post('/payment/webhook', paymentWebhook);
router.use('/user', authMiddleware);
router.use('/order', authMiddleware);
router.use('/payment', authMiddleware);
router.use('/review', authMiddleware);
router.use('/seller-application', authMiddleware);
router.use('/seller-reviews', authMiddleware);
router.use('/admin', authMiddleware);

// Public routes - no auth required (listing and category are publicly browsable)
// optionalAuthMiddleware attaches req.user when a valid session exists so
// sellers can see their own listings (all statuses) and admins can see
// inactive categories, while visitors only see public data.
router.use('/listing', optionalAuthMiddleware);
router.use('/category', optionalAuthMiddleware);
router.use('/category', categoryRoute);
router.use('/listing', listingRoute);
router.use('/assistant', assistantRoute);
router.use('/notifications', notificationRoute);

router.use('/user', userRoute);
router.use('/order', orderRoute);
router.use('/payment', paymentRoute);
router.use('/review', reviewRoute);
router.use('/seller-application', sellerApplicationRoute);
router.use('/seller-reviews', sellerReviewRoute);
router.use('/admin', adminRoute);

export default router;
