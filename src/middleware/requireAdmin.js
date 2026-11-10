// Express middleware : only admins (users.is_admin , set with scripts/makeAdmin.js) may go on.
// Must run after verifyFirebaseToken and loadUser (it needs req.userId).

const pool = require('../config/db');

async function requireAdmin(req, res, next) {
  try {
    const { rows } = await pool.query('SELECT is_admin FROM users WHERE id = $1', [req.userId]);
    if (!rows[0] || !rows[0].is_admin) {
      return res.status(403).json({ code: 403, msg: 'Admins only', data: null });
    }
    return next();
  } catch (err) {
    console.error('requireAdmin failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

module.exports = requireAdmin;
