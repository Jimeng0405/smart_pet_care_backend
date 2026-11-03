// Firebase Admin SDK setup.
// Initializes Firebase once on the server so we can verify the ID tokens that
// the mobile app gets after signing in. Exports the Auth service.

const https = require('https');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');

// verifyIdToken downloads Google's public keys (cached for a few hours).
// family: 4 -> only look up IPv4 addresses. Some routers never answer the IPv6 (AAAA)
// DNS query, so every lookup waited ~5s and the first sign in after a restart timed out.
// keepAlive reuses the connection for the next download.
const httpAgent = new https.Agent({ family: 4, keepAlive: true });

// reads the service account json from GOOGLE_APPLICATION_CREDENTIALS
// (that env var holds the path to the key file downloaded from the Firebase console)
initializeApp({ credential: applicationDefault(httpAgent), httpAgent });

// auth.verifyIdToken(...) is used by middleware/verifyFirebaseToken.js
module.exports = { auth: getAuth() };
