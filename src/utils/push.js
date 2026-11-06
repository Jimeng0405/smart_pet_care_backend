// Push notifications (FCM) for booking changes.
// The app saves its FCM token with POST /devices , here we send to every phone of a user.
// A failed push never fails the request , the booking change is already saved.

const pool = require('../config/db');
const { messaging } = require('../config/firebase');

// FCM answers these for a token that is gone (app removed , signed out , ...)
const DEAD_TOKEN_CODES = [
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
  'messaging/invalid-argument',
];

// data values must be strings
function stringify(data) {
  const result = {};
  for (const [key, value] of Object.entries(data || {})) {
    if (value !== undefined && value !== null) result[key] = String(value);
  }
  return result;
}

async function sendToUser(userId, { title, body, data }) {
  try {
    const { rows } = await pool.query('SELECT token FROM device_tokens WHERE user_id = $1', [userId]);
    if (rows.length === 0) return;
    const tokens = rows.map((r) => r.token);

    const result = await messaging.sendEachForMulticast({
      tokens,
      notification: { title, body },
      data: stringify(data),
      android: { priority: 'high', notification: { channelId: 'bookings' } },
      apns: { payload: { aps: { sound: 'default' } } },
    });

    const dead = tokens.filter(
      (_, i) => !result.responses[i].success && DEAD_TOKEN_CODES.includes(result.responses[i].error?.code),
    );
    if (dead.length > 0) {
      await pool.query('DELETE FROM device_tokens WHERE token = ANY($1)', [dead]);
    }
  } catch (err) {
    console.error('push failed:', err.message);
  }
}

module.exports = { sendToUser };
