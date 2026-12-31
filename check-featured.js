require('dotenv').config();
const { getDatabase } = require('./src/config/db');

async function check() {
  const db = await getDatabase();
  const featuredCount = await db.collection('listings').countDocuments({ isFeatured: true });
  console.log('Featured listings count:', featuredCount);
  const total = await db.collection('listings').countDocuments();
  console.log('Total listings:', total);
  const approved = await db.collection('listings').countDocuments({ status: 'approved' });
  console.log('Approved listings:', approved);
  // Get some sample listings with isFeatured
  const samples = await db.collection('listings').find({ isFeatured: true }).limit(3).toArray();
  console.log('Sample featured listings:');
  samples.forEach((s, i) => {
    console.log(i+1, 'Title:', s.title, 'Status:', s.status, 'isFeatured:', s.isFeatured, 'isActive:', s.isActive);
  });
  // Also check approved but not featured
  const approvedNotFeatured = await db.collection('listings').find({ status: 'approved', isFeatured: false }).limit(3).toArray();
  console.log('Sample approved not featured:');
  approvedNotFeatured.forEach((s, i) => {
    console.log(i+1, 'Title:', s.title, 'Status:', s.status, 'isFeatured:', s.isFeatured);
  });
}

check().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });