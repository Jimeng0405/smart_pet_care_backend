// Firebase Admin SDK setup.
// Initializes Firebase once on the server so we can verify the ID tokens that
// the mobile app gets after signing in. Exports the Auth service.

const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

// reads the service account json from GOOGLE_APPLICATION_CREDENTIALS
// (that env var holds the path to the key file downloaded from the Firebase console)
initializeApp({ credential: applicationDefault() });

// auth.verifyIdToken(...) is used by middleware/verifyFirebaseToken.js
module.exports = { auth: getAuth() };
