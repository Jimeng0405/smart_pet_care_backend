// Photo uploads , mounted under /uploads in app.js (next to the static file serving).
// The app uploads the photos first , then sends the returned paths with POST / PUT /listings.

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const multer = require('multer');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { LISTINGS_DIR } = require('../utils/uploads');

const MAX_PHOTOS = 8;
// the app already shrinks photos to ~1280px , 8 MB leaves plenty of room
const MAX_FILE_SIZE = 8 * 1024 * 1024;

const EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

const upload = multer({
  storage: multer.diskStorage({
    destination: LISTINGS_DIR,
    // random name , never the name from the phone
    filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${EXTENSIONS[file.mimetype]}`),
  }),
  limits: { fileSize: MAX_FILE_SIZE, files: MAX_PHOTOS },
  fileFilter: (req, file, cb) => {
    if (EXTENSIONS[file.mimetype]) return cb(null, true);
    return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'photos'));
  },
});

const router = express.Router();

// POST /uploads/listing-photos (multipart , field "photos" , up to 8 images)
//   -> { paths: ['uploads/listings/<uuid>.jpg', ...] } in the same order
router.post('/listing-photos', verifyFirebaseToken, loadUser, (req, res) => {
  upload.array('photos', MAX_PHOTOS)(req, res, (err) => {
    if (err) {
      const msg =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'A photo is too large (max 8 MB)'
          : err.code === 'LIMIT_FILE_COUNT'
            ? `You can upload up to ${MAX_PHOTOS} photos`
            : err.code === 'LIMIT_UNEXPECTED_FILE'
              ? 'Only JPG, PNG or WEBP photos are allowed'
              : 'Upload failed. Please try again';
      if (!(err instanceof multer.MulterError)) console.error('upload failed:', err);
      return res.status(400).json({ code: 400, msg, data: null });
    }
    const files = req.files || [];
    if (files.length === 0) {
      return res.status(400).json({ code: 400, msg: 'No photos received', data: null });
    }
    const paths = files.map((f) => `uploads/listings/${path.basename(f.path)}`);
    return res.status(200).json({ code: 200, msg: 'Uploaded', data: { paths } });
  });
});

module.exports = router;
