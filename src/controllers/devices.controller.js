// Handlers for the /devices routes : the FCM token of each phone a user is signed in on.

const pool = require('../config/db');
const { badRequest, serverError } = require('../utils/request');

const PLATFORMS = ['android', 'ios'];

// POST /devices { token , platform } -> save this phone's token for the signed in user
// a token that belonged to someone else (signed out on a shared phone) moves to this user
async function saveDevice(req, res) {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  const platform = PLATFORMS.includes(req.body?.platform) ? req.body.platform : null;
  if (!token || token.length > 255) return badRequest(res, 'Invalid token');

  try {
    await pool.query(
      `INSERT INTO device_tokens (token, user_id, platform) VALUES ($1, $2, $3)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, platform = EXCLUDED.platform,
                                         updated_at = NOW()`,
      [token, req.userId, platform],
    );
    return res.status(200).json({ code: 200, msg: 'OK', data: null });
  } catch (err) {
    return serverError(res, 'saveDevice', err);
  }
}

// DELETE /devices { token } -> signing out , stop pushing to this phone
async function deleteDevice(req, res) {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) return badRequest(res, 'Invalid token');

  try {
    await pool.query('DELETE FROM device_tokens WHERE token = $1 AND user_id = $2', [token, req.userId]);
    return res.status(200).json({ code: 200, msg: 'OK', data: null });
  } catch (err) {
    return serverError(res, 'deleteDevice', err);
  }
}

module.exports = { saveDevice, deleteDevice };
