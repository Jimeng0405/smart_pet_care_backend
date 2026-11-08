// Lost & Found posts that are still active 60 days after they were made are deleted for good
// (photos too). Reunited posts are closed by the owner and stay until the owner deletes them.
// Runs when the server starts and then every hour (see server.js).

const pool = require('../config/db');
const { deleteUploadedPhotos } = require('../utils/uploads');
const { EXPIRY_DAYS } = require('../controllers/lostFound.controller');

const EVERY_MS = 60 * 60 * 1000;

// returns how many posts were deleted
async function deleteExpiredLostPosts() {
  try {
    // one statement : the photo urls are read from the snapshot before the delete cascades
    const { rows } = await pool.query(
      `WITH expired AS (
         SELECT id FROM lost_found_posts
          WHERE status = 'active' AND created_at < NOW() - make_interval(days => $1)
       ),
       photos AS (
         SELECT url FROM post_images WHERE post_id IN (SELECT id FROM expired)
       ),
       deleted AS (
         DELETE FROM lost_found_posts WHERE id IN (SELECT id FROM expired) RETURNING id
       )
       SELECT (SELECT COUNT(*) FROM deleted) AS count,
              (SELECT COALESCE(json_agg(url), '[]'::json) FROM photos) AS photos`,
      [EXPIRY_DAYS],
    );
    const count = Number(rows[0].count);
    if (count > 0) {
      deleteUploadedPhotos(rows[0].photos);
      console.log(`deleted ${count} lost & found post(s) older than ${EXPIRY_DAYS} days`);
    }
    return count;
  } catch (err) {
    console.error('deleteExpiredLostPosts failed:', err.message);
    return 0;
  }
}

// started once from server.js
function startCommunityCleanup() {
  deleteExpiredLostPosts();
  // unref : the timer alone does not keep node running (exp : scripts that import the app)
  setInterval(deleteExpiredLostPosts, EVERY_MS).unref();
}

module.exports = { deleteExpiredLostPosts, startCommunityCleanup };
