// Files uploaded by the app (marketplace listing photos , community post photos) are saved on this server's disk
// in <backend>/uploads/... and served at GET /uploads/... (see app.js).
// The database stores the relative path , exp : 'uploads/listings/3f2a....jpg'
// so the app can put its own server address in front (emulator / simulator / phone differ).

const fs = require('fs');
const os = require('os');
const path = require('path');

// <backend>/uploads
const UPLOADS_ROOT = path.join(__dirname, '..', '..', 'uploads');
const LISTINGS_DIR = path.join(UPLOADS_ROOT, 'listings');
// lost & found posts + adoption listings
const COMMUNITY_DIR = path.join(UPLOADS_ROOT, 'community');

fs.mkdirSync(LISTINGS_DIR, { recursive: true });
fs.mkdirSync(COMMUNITY_DIR, { recursive: true });

// only our own photo paths are accepted from the app , nothing like '../../.env'
const LISTING_PHOTO_PATH = /^uploads\/listings\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/;
const COMMUNITY_PHOTO_PATH = /^uploads\/community\/[A-Za-z0-9_-]+\.(jpg|jpeg|png|webp)$/;

function isListingPhotoPath(value) {
  return typeof value === 'string' && LISTING_PHOTO_PATH.test(value);
}

function isCommunityPhotoPath(value) {
  return typeof value === 'string' && COMMUNITY_PHOTO_PATH.test(value);
}

// any photo this server saved
function isUploadedPhotoPath(value) {
  return isListingPhotoPath(value) || isCommunityPhotoPath(value);
}

function isFullUrl(value) {
  return typeof value === 'string' && /^https?:\/\/\S+$/.test(value);
}

// a seeded photo can be a full url , the app's own uploads must be our paths
function isAcceptedPhotoUrl(value) {
  return isListingPhotoPath(value) || isFullUrl(value);
}

function isAcceptedCommunityPhotoUrl(value) {
  return isCommunityPhotoPath(value) || isFullUrl(value);
}

function photoFileExists(value) {
  return isUploadedPhotoPath(value) && fs.existsSync(path.join(UPLOADS_ROOT, '..', value));
}

// remove photos that are no longer used , errors are only logged (a missing file is fine)
// (seed-*.jpg files are shared by several seeded rows , so they stay)
function deleteListingPhotos(urls) {
  for (const url of urls) {
    if (!isUploadedPhotoPath(url) || path.basename(url).startsWith('seed-')) continue;
    fs.unlink(path.join(UPLOADS_ROOT, '..', url), (err) => {
      if (err && err.code !== 'ENOENT') console.error('delete photo failed:', url, err.message);
    });
  }
}

// the address other phones can open , for share links and the public listing page
// PUBLIC_BASE_URL in .env wins (set it once the backend is deployed) ,
// otherwise this computer's wifi ip , exp : http://172.18.106.189:8000
function publicBaseUrl() {
  if (process.env.PUBLIC_BASE_URL) return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  const port = process.env.PORT || 8000;
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const a of addresses || []) {
      if (a.family === 'IPv4' && !a.internal) return `http://${a.address}:${port}`;
    }
  }
  return `http://localhost:${port}`;
}

// 'uploads/listings/x.jpg' -> 'http://<ip>:8000/uploads/listings/x.jpg' , full urls stay as they are
function absoluteUrl(url) {
  if (!url) return null;
  return /^https?:\/\//.test(url) ? url : `${publicBaseUrl()}/${url}`;
}

module.exports = {
  UPLOADS_ROOT,
  LISTINGS_DIR,
  COMMUNITY_DIR,
  isListingPhotoPath,
  isCommunityPhotoPath,
  isAcceptedPhotoUrl,
  isAcceptedCommunityPhotoUrl,
  photoFileExists,
  deleteListingPhotos,
  // same function , a name that fits every kind of photo
  deleteUploadedPhotos: deleteListingPhotos,
  publicBaseUrl,
  absoluteUrl,
};
