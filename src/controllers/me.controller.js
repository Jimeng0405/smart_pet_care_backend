// Handlers for the /me routes : the signed in user's own profile and settings.
// The row was created by POST /auth/sync , these routes read , edit and delete it.

const pool = require('../config/db');
const { normalizePhone } = require('../utils/phone');
const { auth } = require('../config/firebase');
const { toUserProfile } = require('./auth.controller');
const { photoUrlsOfUsers } = require('../services/userCleanup');
const { deleteUploadedPhotos, isAvatarPath, isFullUrl } = require('../utils/uploads');
const { cancelForDeletedAccount } = require('../services/sitterSubscription');

const CONTACT_CHANNELS = ['call', 'whatsapp', 'email'];
const MIN_CONTACT_CHANNELS = 2;
const NOTIFICATION_KEYS = ['enabled', 'reminders', 'chat'];
const LANGUAGES = ['en', 'zh', 'ms'];
// users.login_type of phone accounts , their phone number is the sign in itself
const LOGIN_TYPE_PHONE = 2;
// delete account needs a sign in from the last few minutes (the app asks for it again)
const RECENT_SIGN_IN_SECONDS = 5 * 60;

function badRequest(res, msg) {
  return res.status(400).json({ code: 400, msg, data: null });
}

// GET /me : the signed in user's profile + settings
async function getMe(req, res) {
  try {
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [req.userId]);
    return res.status(200).json({ code: 200, msg: 'OK', data: toUserProfile(rows[0]) });
  } catch (err) {
    console.error('getMe failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

// PUT /me : change only the fields that are sent
// body (all optional) : { name, phone, avatar, contact_channels, show_contact , notification_settings , language }
async function updateMe(req, res) {
  const body = req.body || {};
  // column -> new value , filled while checking the body
  const changes = {};

  try {
    const { rows } = await pool.query('SELECT login_type, phone, avatar, contact_channels, notification_settings FROM users WHERE id = $1', [
      req.userId,
    ]);
    const current = rows[0];

    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 2 || name.length > 100) return badRequest(res, 'Name must be 2 - 100 characters');
      changes.name = name;
    }

    if (body.phone !== undefined) {
      if (current.login_type === LOGIN_TYPE_PHONE) {
        return badRequest(res, 'The phone number of a phone login cannot be changed');
      }
      const typed = typeof body.phone === 'string' ? body.phone.replace(/[\s-]/g, '') : '';
      const phone = typed === '' ? '' : normalizePhone(typed);
      // empty = remove it , otherwise + and 8 - 15 digits , exp : +60123456789
      if (phone === null) return badRequest(res, 'Please enter a valid phone number');
      changes.phone = phone === '' ? null : phone;
    }

    if (body.avatar !== undefined) {
      // a path from POST /uploads/avatar , or a full url (Google photo , older photos)
      const avatar = body.avatar || null;
      if (avatar !== null && !isAvatarPath(avatar) && !isFullUrl(avatar)) return badRequest(res, 'Invalid photo');
      // '' instead of NULL , so POST /auth/sync does not bring the Google photo back
      changes.avatar = avatar || '';
    }

    if (body.contact_channels !== undefined) {
      const channels = body.contact_channels;
      if (!Array.isArray(channels) || channels.some((c) => !CONTACT_CHANNELS.includes(c))) {
        return badRequest(res, 'Invalid contact preference');
      }
      changes.contact_channels = [...new Set(channels)];
      if (changes.contact_channels.length < MIN_CONTACT_CHANNELS) {
        return badRequest(res, 'Please choose at least two contact methods');
      }
    }

    // call / whatsapp need a phone number (the one saved now , or the one already saved)
    const finalPhone = changes.phone !== undefined ? changes.phone : current.phone;
    const finalChannels = changes.contact_channels || current.contact_channels || [];
    if (!finalPhone && finalChannels.some((c) => c === 'call' || c === 'whatsapp')) {
      return badRequest(res, 'Please add a phone number to use Call or WhatsApp');
    }

    if (body.show_contact !== undefined) {
      if (typeof body.show_contact !== 'boolean') return badRequest(res, 'Invalid contact setting');
      changes.show_contact = body.show_contact;
    }

    if (body.notification_settings !== undefined) {
      const settings = body.notification_settings;
      if (settings === null || typeof settings !== 'object') return badRequest(res, 'Invalid notification settings');
      // merge into the saved ones , so the app can send only what changed
      // (old keys that are no longer settings are dropped)
      const merged = Object.fromEntries(
        Object.entries(current.notification_settings || {}).filter(([key]) => NOTIFICATION_KEYS.includes(key)),
      );
      for (const key of Object.keys(settings)) {
        if (!NOTIFICATION_KEYS.includes(key) || typeof settings[key] !== 'boolean') {
          return badRequest(res, 'Invalid notification settings');
        }
        merged[key] = settings[key];
      }
      changes.notification_settings = merged;
    }

    if (body.language !== undefined) {
      if (!LANGUAGES.includes(body.language)) return badRequest(res, 'Unsupported language');
      changes.language = body.language;
    }

    const columns = Object.keys(changes);
    if (columns.length === 0) return badRequest(res, 'Nothing to update');

    // exp : name = $1, language = $2 , the user id is the last parameter
    const setSql = columns.map((column, i) => `${column} = $${i + 1}`).join(', ');
    const values = columns.map((column) => changes[column]);
    const { rows: updated } = await pool.query(
      `UPDATE users SET ${setSql}, updated_at = NOW() WHERE id = $${columns.length + 1} RETURNING *`,
      [...values, req.userId],
    );

    // the old profile photo file is not used any more
    if (changes.avatar !== undefined && current.avatar && current.avatar !== changes.avatar) {
      deleteUploadedPhotos([current.avatar]);
    }
    return res.status(200).json({ code: 200, msg: 'Profile updated', data: toUserProfile(updated[0]) });
  } catch (err) {
    console.error('updateMe failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

// DELETE /me : remove the user for good , their pets / reminders / logs go with it (ON DELETE CASCADE)
// and the Firebase account too , then the photo files (profile , pets , listings , posts).
async function deleteMe(req, res) {
  // auth_time = when the user last typed their password / picked the Google account / used an SMS code
  const signedInAgo = Date.now() / 1000 - (req.firebaseUser.auth_time || 0);
  if (signedInAgo > RECENT_SIGN_IN_SECONDS) {
    return res.status(401).json({ code: 401, msg: 'Please sign in again to delete your account', data: null });
  }

  const client = await pool.connect();
  try {
    // one transaction : if Firebase fails , the database rows come back (ROLLBACK)
    await client.query('BEGIN');
    // first : once the row is gone there is no way to find the subscription to stop it
    await cancelForDeletedAccount(req.userId);
    // the photo files of my profile / pets / listings / community posts , removed once the rows are gone
    const photos = await photoUrlsOfUsers([req.userId], client);
    await client.query('DELETE FROM users WHERE id = $1', [req.userId]);
    try {
      await auth.deleteUser(req.firebaseUser.uid);
    } catch (err) {
      // already deleted (exp : an earlier try failed after this step) , the rows can go too
      if (err.code !== 'auth/user-not-found') throw err;
    }
    await client.query('COMMIT');
    deleteUploadedPhotos(photos);
    return res.status(200).json({ code: 200, msg: 'Account deleted', data: null });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('deleteMe failed:', err);
    return res.status(500).json({ code: 500, msg: 'Could not delete the account. Please try again', data: null });
  } finally {
    client.release();
  }
}

module.exports = { getMe, updateMe, deleteMe };
