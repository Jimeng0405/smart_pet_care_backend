// Wipes ALL test data so testing can start over from an empty app.
// Usage: npm run db:reset           -> only shows what would be deleted
//        npm run db:reset -- --yes  -> deletes it
//
// Deleted :
//   - Stripe (test mode only) : cancels the sitter subscriptions saved in sitter_profiles
//   - Firebase Storage : every file under users/ (avatars , pet photos)
//   - Firestore : chats (+ messages) and notifications
//   - Firebase Authentication : EVERY account
//   - PostgreSQL : every table except KEEP_TABLES (ids restart from 1)
//   - uploads/listings and uploads/community photo files (seedCommunity.js downloads its photos again)
// Kept : reference data in KEEP_TABLES (marketplace categories , PetBot FAQs).

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { getStorage } = require('firebase-admin/storage');
const pool = require('../src/config/db');
const { auth, firestore } = require('../src/config/firebase');

const KEEP_TABLES = ['listing_categories', 'faqs'];
// booking_chats : old booking chats from before Booking moved to the shared chats collection
const FIRESTORE_COLLECTIONS = ['chats', 'notifications', 'booking_chats'];
const STORAGE_PREFIX = 'users/';
const UPLOAD_DIRS = ['listings', 'community'].map((d) => path.join(__dirname, '..', 'uploads', d));

function storageBucketName() {
  if (process.env.FIREBASE_STORAGE_BUCKET) return process.env.FIREBASE_STORAGE_BUCKET;
  const key = JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS));
  return `${key.project_id}.firebasestorage.app`;
}

async function wipeTables() {
  const { rows } = await pool.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
  );
  return rows.map((r) => r.table_name).filter((t) => !KEEP_TABLES.includes(t));
}

async function stripeSubscriptions() {
  const { rows } = await pool.query(
    'SELECT stripe_subscription_id AS id FROM sitter_profiles WHERE stripe_subscription_id IS NOT NULL',
  );
  return rows.map((r) => r.id);
}

async function allAuthUids() {
  const uids = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    uids.push(...page.users.map((u) => u.uid));
    pageToken = page.pageToken;
  } while (pageToken);
  return uids;
}

function uploadFiles() {
  return UPLOAD_DIRS.flatMap((dir) =>
    fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => path.join(dir, f)) : [],
  );
}

async function main() {
  const confirm = process.argv.includes('--yes');

  const tables = await wipeTables();
  const counts = {};
  for (const t of tables) {
    counts[t] = Number((await pool.query(`SELECT COUNT(*) FROM "${t}"`)).rows[0].count);
  }
  const subs = await stripeSubscriptions();
  const bucket = getStorage().bucket(storageBucketName());
  // Storage may not be enabled for the project yet , then there is nothing to delete
  const [bucketExists] = await bucket.exists();
  const [storageFiles] = bucketExists ? await bucket.getFiles({ prefix: STORAGE_PREFIX }) : [[]];
  const fsCounts = {};
  for (const c of FIRESTORE_COLLECTIONS) {
    fsCounts[c] = (await firestore.collection(c).count().get()).data().count;
  }
  const uids = await allAuthUids();
  const files = uploadFiles();

  console.log('PostgreSQL tables to empty (kept: ' + KEEP_TABLES.join(', ') + '):');
  for (const t of tables) console.log(`  ${t.padEnd(24)} ${counts[t]} row(s)`);
  console.log(`Stripe subscriptions to cancel : ${subs.length}`);
  console.log(
    `Firebase Storage files (${bucket.name}/${STORAGE_PREFIX}) : ` +
      (bucketExists ? storageFiles.length : '0 (bucket not created)'),
  );
  for (const c of FIRESTORE_COLLECTIONS) console.log(`Firestore ${c} (top-level docs) : ${fsCounts[c]}`);
  console.log(`Firebase Auth accounts : ${uids.length}`);
  console.log(`Upload files on disk : ${files.length}`);

  if (!confirm) {
    console.log('\nNothing deleted. Run again with --yes to delete all of the above.');
    return;
  }

  // 1. Stripe , before the rows holding the subscription ids are gone
  if (subs.length > 0) {
    if (!(process.env.STRIPE_SECRET_KEY || '').startsWith('sk_test_')) {
      throw new Error('STRIPE_SECRET_KEY is not a test key , refusing to cancel subscriptions');
    }
    const stripe = require('../src/config/stripe').getStripe();
    for (const id of subs) {
      try {
        const sub = await stripe.subscriptions.retrieve(id);
        if (sub.status !== 'canceled') await stripe.subscriptions.cancel(id);
        console.log(`  Stripe ${id} canceled`);
      } catch (err) {
        console.log(`  Stripe ${id} skipped : ${err.message}`);
      }
    }
  }

  // 2. Firebase Storage
  if (storageFiles.length > 0) await bucket.deleteFiles({ prefix: STORAGE_PREFIX });
  console.log(`Firebase Storage : ${storageFiles.length} file(s) deleted`);

  // 3. Firestore (recursiveDelete also removes the messages subcollections)
  for (const c of FIRESTORE_COLLECTIONS) {
    await firestore.recursiveDelete(firestore.collection(c));
    console.log(`Firestore ${c} deleted`);
  }

  // 4. Firebase Auth
  for (let i = 0; i < uids.length; i += 1000) {
    const res = await auth.deleteUsers(uids.slice(i, i + 1000));
    if (res.failureCount > 0) console.log(`  ${res.failureCount} auth account(s) failed to delete`);
  }
  console.log(`Firebase Auth : ${uids.length} account(s) deleted`);

  // 5. PostgreSQL , one statement so foreign keys between these tables are fine
  if (tables.length > 0) {
    await pool.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} RESTART IDENTITY`);
  }
  console.log(`PostgreSQL : ${tables.length} table(s) emptied`);

  // 6. photo files
  for (const f of files) fs.rmSync(f, { force: true });
  console.log(`Upload files : ${files.length} deleted`);

  console.log('\nDone. Log out / reinstall the app on each device so the old session is cleared.');
}

main()
  .catch((err) => {
    console.error('Reset failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
