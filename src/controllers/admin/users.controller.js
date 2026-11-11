// Admin website : the signed in admin (A1) and user management (A3).

const fs = require('fs');
const pool = require('../../config/db');
const { auth } = require('../../config/firebase');
const { photoUrlsOfUsers } = require('../../services/userCleanup');
const { cancelForDeletedAccount, SITTER_ACTIVE } = require('../../services/sitterSubscription');

// a sitter = has paid : a saved sitter profile alone (payment page not finished) is still a user
const IS_SITTER = `EXISTS (SELECT 1 FROM sitter_profiles sp WHERE sp.user_id = u.id AND ${SITTER_ACTIVE})`;
const { deleteUploadedPhotos } = require('../../utils/uploads');
const { normalizePhone } = require('../../utils/phone');
const {
  ok,
  badRequest,
  notFound,
  serverError,
  parseId,
  paging,
  likeParam,
  parseDate,
  isBadDate,
  where,
  text,
  updateRow,
} = require('./common');

// seed accounts have no Firebase account
const DEMO_PREFIX = 'demo-';
const LOGIN_TYPES = { 1: 'email', 2: 'phone', 3: 'google' };

const USER_FIELDS = `u.id, u.firebase_uid, u.name, u.email, u.phone, u.avatar, u.description, u.login_type,
  u.email_verified, u.is_admin, u.suspended, u.suspended_reason, u.language, u.last_login_at, u.created_at, u.updated_at`;

// GET /admin/me -> the admin's own row (the website signs out anyone else : requireAdmin answers 403)
async function me(req, res) {
  try {
    const { rows } = await pool.query(`SELECT ${USER_FIELDS} FROM users u WHERE u.id = $1`, [req.userId]);
    return ok(res, rows[0]);
  } catch (err) {
    return serverError(res, 'admin me', err);
  }
}

// GET /admin/users?q=&login_type=1&role=sitter|admin|user&status=active|suspended&from=&to=&page=&page_size=
async function listUsers(req, res) {
  const { q, login_type: loginType, role, status } = req.query;
  const from = parseDate(req.query.from);
  const to = parseDate(req.query.to);
  if (isBadDate(from) || isBadDate(to)) return badRequest(res, 'Invalid date');
  const w = where();
  if (q) {
    const like = likeParam(q);
    w.add('(u.name ILIKE ? OR u.email ILIKE ? OR u.phone ILIKE ?)', like, like, like);
  }
  if (loginType) {
    if (!LOGIN_TYPES[loginType]) return badRequest(res, 'Invalid login type');
    w.add('u.login_type = ?', Number(loginType));
  }
  if (role === 'admin') w.add('u.is_admin');
  else if (role === 'sitter') w.add(IS_SITTER);
  else if (role === 'user') w.add(`NOT u.is_admin AND NOT ${IS_SITTER}`);
  else if (role) return badRequest(res, 'Invalid role');
  if (status === 'suspended') w.add('u.suspended');
  else if (status === 'active') w.add('NOT u.suspended');
  else if (status) return badRequest(res, 'Invalid status');
  if (from) w.add('u.created_at >= ?', from);
  // "to" is a day : the whole day is included
  if (to) w.add("u.created_at < ?::date + INTERVAL '1 day'", req.query.to);

  const { page, pageSize, limit, offset } = paging(req.query);
  try {
    const count = await pool.query(`SELECT COUNT(*)::int AS total FROM users u ${w.sql()}`, w.params);
    const limitParam = w.push(limit);
    const offsetParam = w.push(offset);
    const { rows } = await pool.query(
      `SELECT ${USER_FIELDS},
              ${IS_SITTER} AS is_sitter,
              (SELECT COUNT(*)::int FROM pets p WHERE p.user_id = u.id) AS pet_count
         FROM users u ${w.sql()}
        ORDER BY u.created_at DESC
        LIMIT ${limitParam} OFFSET ${offsetParam}`,
      w.params,
    );
    return ok(res, { items: rows, total: count.rows[0].total, page, page_size: pageSize });
  } catch (err) {
    return serverError(res, 'admin listUsers', err);
  }
}

// GET /admin/users/:id -> 360 view : profile , pets , bookings , listings , lost posts , adoptions , status history
async function getUser(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'User not found');
  try {
    const { rows } = await pool.query(`SELECT ${USER_FIELDS} FROM users u WHERE u.id = $1`, [id]);
    if (!rows[0]) return notFound(res, 'User not found');
    const [pets, bookings, listings, posts, adoptions, applications, logs, sitter] = await Promise.all([
      pool.query(
        `SELECT id, name, species, breed, gender, to_char(dob, 'YYYY-MM-DD') AS dob, photo_url, created_at
           FROM pets WHERE user_id = $1 ORDER BY created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT b.id, b.type, b.status, b.title, b.service, b.place_name, b.start_at, b.end_at, b.price, b.created_at,
                su.name AS sitter_name,
                CASE WHEN b.user_id = $1 THEN 'owner' ELSE 'sitter' END AS my_role
           FROM bookings b
           LEFT JOIN sitter_profiles sp ON sp.id = b.sitter_id
           LEFT JOIN users su ON su.id = sp.user_id
          WHERE b.user_id = $1 OR sp.user_id = $1
          ORDER BY b.start_at DESC LIMIT 100`,
        [id],
      ),
      pool.query(
        `SELECT id, title, price, category, status, hidden, created_at FROM listings WHERE user_id = $1 ORDER BY created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT id, pet_name, species, status, hidden, last_seen_place, created_at
           FROM lost_found_posts WHERE user_id = $1 ORDER BY created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT id, name, species, status, hidden, area, created_at FROM adoption_animals WHERE user_id = $1 ORDER BY created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT ap.id, ap.status, ap.created_at, a.id AS animal_id, a.name AS animal_name
           FROM adoption_applications ap JOIN adoption_animals a ON a.id = ap.animal_id
          WHERE ap.user_id = $1 ORDER BY ap.created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT l.id, l.action, l.reason, l.created_at, a.name AS admin_name, a.email AS admin_email
           FROM user_status_logs l LEFT JOIN users a ON a.id = l.admin_id
          WHERE l.user_id = $1 ORDER BY l.created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT sp.id, sp.subscription_status, sp.subscription_period_end, sp.hidden, ${SITTER_ACTIVE} AS active
           FROM sitter_profiles sp WHERE sp.user_id = $1`,
        [id],
      ),
    ]);
    return ok(res, {
      user: rows[0],
      pets: pets.rows,
      bookings: bookings.rows,
      listings: listings.rows,
      lost_posts: posts.rows,
      adoptions: adoptions.rows,
      adoption_applications: applications.rows,
      status_logs: logs.rows,
      sitter: sitter.rows[0] || null,
    });
  } catch (err) {
    return serverError(res, 'admin getUser', err);
  }
}

// PATCH /admin/users/:id { name? , phone? , description? }
async function updateUser(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'User not found');
  const body = req.body || {};
  const changes = {};
  const name = text(body, 'name', { min: 2, max: 100, label: 'Name' });
  if (name.error) return badRequest(res, name.error);
  if (!name.skip) changes.name = name.value;
  if (body.phone !== undefined) {
    if (body.phone === null || String(body.phone).trim() === '') changes.phone = null;
    else {
      const phone = normalizePhone(String(body.phone));
      if (!phone) return badRequest(res, 'Invalid phone number');
      changes.phone = phone;
    }
  }
  const description = text(body, 'description', { max: 500, label: 'Description' });
  if (description.error) return badRequest(res, description.error);
  if (!description.skip) changes.description = description.value;
  if (Object.keys(changes).length === 0) return badRequest(res, 'Nothing to change');

  try {
    const row = await updateRow(pool, 'users u', id, changes, USER_FIELDS);
    if (!row) return notFound(res, 'User not found');
    return ok(res, row, 'User updated');
  } catch (err) {
    return serverError(res, 'admin updateUser', err);
  }
}

// DELETE /admin/users/:id -> the Firebase account , the row (everything cascades) and the photo files
async function deleteUser(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'User not found');
  if (String(id) === String(req.userId)) return badRequest(res, 'You cannot delete your own account here');

  const client = await pool.connect();
  try {
    const { rows } = await client.query('SELECT firebase_uid, is_admin FROM users WHERE id = $1', [id]);
    if (!rows[0]) return notFound(res, 'User not found');
    if (rows[0].is_admin) return badRequest(res, 'Remove the admin role first (scripts/makeAdmin.js --remove)');

    await client.query('BEGIN');
    // a sitter's Stripe subscription would keep charging otherwise
    await cancelForDeletedAccount(id).catch((err) => {
      if (err.code !== 'stripe_not_configured') throw err;
    });
    const photos = await photoUrlsOfUsers([id], client);
    await client.query('DELETE FROM users WHERE id = $1', [id]);
    if (!rows[0].firebase_uid.startsWith(DEMO_PREFIX)) {
      try {
        await auth.deleteUser(rows[0].firebase_uid);
      } catch (err) {
        if (err.code !== 'auth/user-not-found') throw err;
      }
    }
    await client.query('COMMIT');
    deleteUploadedPhotos(photos);
    return ok(res, null, 'User deleted');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return serverError(res, 'admin deleteUser', err);
  } finally {
    client.release();
  }
}

// POST /admin/users/:id/suspend { reason } , POST /admin/users/:id/reactivate { reason? }
function setSuspended(suspend) {
  return async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return notFound(res, 'User not found');
    const reason = text(req.body || {}, 'reason', { max: 300, required: suspend, label: 'Reason' });
    if (reason.error) return badRequest(res, reason.error);
    if (suspend && String(id) === String(req.userId)) return badRequest(res, 'You cannot suspend yourself');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `UPDATE users SET suspended = $2, suspended_reason = $3, updated_at = NOW()
          WHERE id = $1 RETURNING firebase_uid`,
        [id, suspend, suspend ? reason.value : null],
      );
      if (!rows[0]) {
        await client.query('ROLLBACK');
        return notFound(res, 'User not found');
      }
      await client.query(
        'INSERT INTO user_status_logs (user_id, action, reason, admin_id) VALUES ($1, $2, $3, $4)',
        [id, suspend ? 'suspended' : 'reactivated', reason.value ?? null, req.userId],
      );
      const uid = rows[0].firebase_uid;
      if (!uid.startsWith(DEMO_PREFIX)) {
        try {
          await auth.updateUser(uid, { disabled: suspend });
          // signs the user out on every phone (the app needs a new token within the hour)
          if (suspend) await auth.revokeRefreshTokens(uid);
        } catch (err) {
          if (err.code !== 'auth/user-not-found') throw err;
        }
      }
      await client.query('COMMIT');
      return ok(res, null, suspend ? 'User suspended' : 'User reactivated');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      return serverError(res, 'admin setSuspended', err);
    } finally {
      client.release();
    }
  };
}

// the Firebase project id , from the service account json (same as config/firebase.js)
function projectId() {
  return JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)).project_id;
}

// Firebase sends the email itself (its own template) : Identity Toolkit accounts:sendOobCode
// called with the service account , which may name any user's email for both kinds
async function sendFirebaseEmail(requestType, email) {
  const { access_token: token } = await auth.app.options.credential.getAccessToken();
  const response = await fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${projectId()}/accounts:sendOobCode`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestType, email }),
    },
  );
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`sendOobCode ${response.status}: ${detail}`);
  }
}

// POST /admin/users/:id/email { type: 'password_reset' | 'verify_email' } -> email accounts only
async function sendEmail(req, res) {
  const id = parseId(req.params.id);
  if (!id) return notFound(res, 'User not found');
  const type = req.body?.type;
  if (!['password_reset', 'verify_email'].includes(type)) return badRequest(res, 'Invalid email type');
  try {
    const { rows } = await pool.query('SELECT email, login_type, firebase_uid FROM users WHERE id = $1', [id]);
    const user = rows[0];
    if (!user) return notFound(res, 'User not found');
    if (user.login_type !== 1 || !user.email) return badRequest(res, 'Only email & password accounts get these emails');
    if (user.firebase_uid.startsWith(DEMO_PREFIX)) return badRequest(res, 'Demo accounts have no Firebase account');
    if (type === 'verify_email') {
      const record = await auth.getUser(user.firebase_uid);
      if (record.emailVerified) return badRequest(res, 'This email is already verified');
    }
    await sendFirebaseEmail(type === 'password_reset' ? 'PASSWORD_RESET' : 'VERIFY_EMAIL', user.email);
    return ok(res, null, type === 'password_reset' ? 'Password reset email sent' : 'Verification email sent');
  } catch (err) {
    return serverError(res, 'admin sendEmail', err);
  }
}

module.exports = {
  me,
  listUsers,
  getUser,
  updateUser,
  deleteUser,
  suspendUser: setSuspended(true),
  reactivateUser: setSuspended(false),
  sendEmail,
};
