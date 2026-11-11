// Admin website : dashboard numbers and charts (A2).

const pool = require('../../config/db');
const { SITTER_ACTIVE } = require('../../services/sitterSubscription');
const { ok, badRequest, serverError, dayRange } = require('./common');

// GET /admin/stats?from=YYYY-MM-DD&to=YYYY-MM-DD (default : the last 30 days)
// cards are totals right now , charts are for the date range
async function getStats(req, res) {
  const days = dayRange(req.query);
  if (days.error) return badRequest(res, days.error);
  const { from, to } = days;
  // [from , to + 1 day)
  const range = [from, to];

  try {
    const [cards, users, bookings, listings, ai] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*) FROM users)::int AS total_users,
           (SELECT COUNT(*) FROM sitter_profiles sp WHERE ${SITTER_ACTIVE})::int AS active_sitters,
           (SELECT COUNT(*) FROM pets)::int AS pets,
           (SELECT COUNT(*) FROM listings WHERE status = 'active')::int AS active_listings,
           (SELECT COUNT(*) FROM bookings WHERE type = 'sitter')::int AS sitter_bookings,
           (SELECT COUNT(*) FROM lost_found_posts WHERE status = 'active')::int AS open_lost_posts,
           (SELECT COUNT(*) FROM adoption_animals WHERE status = 'available')::int AS available_adoptions,
           (SELECT COUNT(*) FROM adoption_applications WHERE status = 'pending')::int AS pending_applications`,
      ),
      // weeks start on Monday , every week in the range is listed (0 when nobody joined)
      pool.query(
        `SELECT to_char(w.week, 'YYYY-MM-DD') AS week, COUNT(u.id)::int AS count
           FROM generate_series(date_trunc('week', $1::date), date_trunc('week', $2::date), INTERVAL '1 week') AS w(week)
           LEFT JOIN users u ON date_trunc('week', u.created_at) = w.week
                            AND u.created_at >= $1::date AND u.created_at < $2::date + INTERVAL '1 day'
          GROUP BY w.week ORDER BY w.week`,
        range,
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count FROM bookings
          WHERE type = 'sitter' AND created_at >= $1::date AND created_at < $2::date + INTERVAL '1 day'
          GROUP BY status ORDER BY count DESC`,
        range,
      ),
      pool.query(
        `SELECT c.slug, c.name, COUNT(l.id)::int AS count
           FROM listing_categories c
           LEFT JOIN listings l ON l.category = c.slug
                               AND l.created_at >= $1::date AND l.created_at < $2::date + INTERVAL '1 day'
          GROUP BY c.slug, c.name, c.sort_order ORDER BY c.sort_order`,
        range,
      ),
      pool.query(
        `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, COALESCE(SUM(cu.ai_count), 0)::int AS count
           FROM generate_series($1::date, $2::date, INTERVAL '1 day') AS d(day)
           LEFT JOIN chat_usage cu ON cu.day = d.day::date
          GROUP BY d.day ORDER BY d.day`,
        range,
      ),
    ]);
    return ok(res, {
      from,
      to,
      cards: cards.rows[0],
      new_users_per_week: users.rows,
      sitter_bookings_by_status: bookings.rows,
      listings_per_category: listings.rows,
      ai_questions_per_day: ai.rows,
    });
  } catch (err) {
    return serverError(res, 'admin getStats', err);
  }
}

module.exports = { getStats };
