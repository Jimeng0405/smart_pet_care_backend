// Firebase Admin SDK setup.
// Initializes Firebase once on the server so we can verify the ID tokens that
// the mobile app gets after signing in. Exports the Auth , Messaging (push)
// and Firestore (Messages chats , in-app notifications) services.

const fs = require('fs');
const https = require('https');
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getMessaging } = require('firebase-admin/messaging');
const { getFirestore } = require('firebase-admin/firestore');

// verifyIdToken downloads Google's public keys (cached for a few hours).
// family: 4 -> only look up IPv4 addresses. Some routers never answer the IPv6 (AAAA)
// DNS query, so every lookup waited ~5s and the first sign in after a restart timed out.
// keepAlive: false -> a new connection for every download. A kept-alive connection dies
// silently when the laptop sleeps or changes wifi / hotspot ; the next key download
// (hours later) reused it and waited forever (firebase-admin sets no timeout on it),
// so every request failed until the server was restarted.
const httpAgent = new https.Agent({ family: 4, keepAlive: false });

// reads the service account json from GOOGLE_APPLICATION_CREDENTIALS
// (that env var holds the path to the key file downloaded from the Firebase console)
initializeApp({ credential: applicationDefault(httpAgent), httpAgent });

const auth = getAuth();

// download Google's public keys when the server starts , not during the first user's request
// (on a slow network that download took 12 s+ and the app's request timed out).
// A well formed token with an unknown key id makes verifyIdToken fetch the keys and then
// reject it , so the error is expected ; the keys stay cached for the real requests.
async function warmUpAuth() {
  // the token must name this project , or it is rejected before the keys are fetched
  let projectId;
  try {
    projectId = JSON.parse(fs.readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS)).project_id;
  } catch (err) {
    return;
  }
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const token = [
    part({ alg: 'RS256', kid: 'warm-up', typ: 'JWT' }),
    part({ aud: projectId, iss: `https://securetoken.google.com/${projectId}`, sub: 'warm-up', iat: now, exp: now + 60, auth_time: now }),
    'd2FybS11cA',
  ].join('.');
  const start = Date.now();
  await auth.verifyIdToken(token).catch(() => {});
  console.log(`Firebase keys ready in ${Date.now() - start}ms`);
}

// auth.verifyIdToken(...) is used by middleware/verifyFirebaseToken.js
// messaging : utils/push.js , firestore : Messages chats + utils/notify.js
module.exports = { auth, messaging: getMessaging(), firestore: getFirestore(), warmUpAuth };
