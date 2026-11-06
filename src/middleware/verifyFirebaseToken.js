// Express middleware that protects a route with Firebase Authentication.
// The client signs in with the Firebase SDK, gets an ID token, and sends it as
//   Authorization: Bearer <ID token>
// This middleware verifies that token with Firebase Admin. If it is valid the
// request continues to the next handler, otherwise it is rejected with 401.

const { auth } = require('../config/firebase');

// checking a token may need Google's keys from the internet ; never let a request hang on it
const VERIFY_TIMEOUT_MS = 10000;

// verifyIdToken , or an error with code 'timeout' after VERIFY_TIMEOUT_MS
function verifyWithTimeout(idToken) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error('verifyIdToken took too long');
      err.code = 'timeout';
      reject(err);
    }, VERIFY_TIMEOUT_MS);
  });
  return Promise.race([auth.verifyIdToken(idToken), timeout]).finally(() => clearTimeout(timer));
}

// check "Authorization: Bearer <Firebase ID token>" and put the decoded token on req.firebaseUser
async function verifyFirebaseToken(req, res, next) {
  const header = req.headers.authorization || '';
  // "Bearer abc.def.ghi" -> scheme = "Bearer", idToken = "abc.def.ghi"
  const [scheme, idToken] = header.split(' ');

  if (scheme !== 'Bearer' || !idToken) {
    return res.status(401).json({ code: 401, msg: 'Missing auth token', data: null });
  }

  try {
    // checks the signature, expiry and project of the token, and returns its claims
    // (uid, email, email_verified, phone_number, firebase.sign_in_provider, ...)
    req.firebaseUser = await verifyWithTimeout(idToken);
    // token is good, hand over to the next middleware / controller
    return next();
  } catch (err) {
    // Google could not be reached in time : the token may be fine , ask the app to retry
    if (err.code === 'timeout') {
      console.error('verifyIdToken timed out (network to Google)');
      return res
        .status(503)
        .json({ code: 503, msg: 'Could not check your sign in. Please try again', data: null });
    }
    // forged, expired or wrong-project token
    console.error('verifyIdToken failed:', err.code || err.message);
    return res.status(401).json({ code: 401, msg: 'Invalid or expired auth token', data: null });
  }
}

module.exports = verifyFirebaseToken;
