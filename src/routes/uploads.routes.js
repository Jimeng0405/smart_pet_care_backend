// Photo uploads , mounted under /uploads in app.js (next to the static file serving).
// The app uploads the photos first , then sends the returned paths with
// POST / PUT /listings , /lost-found , /adoptions , /pets (photo_url) or PUT /me (avatar).

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const multer = require('multer');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const { LISTINGS_DIR, COMMUNITY_DIR, PETS_DIR, AVATARS_DIR } = require('../utils/uploads');

// the app already shrinks photos to ~1600px , 8 MB leaves plenty of room
const MAX_FILE_SIZE = 8 * 1024 * 1024;

const EXTENSIONS = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };

// POST handler that saves up to maxPhotos images (field "photos") into dir
//   -> { paths: ['uploads/<folder>/<uuid>.jpg', ...] } in the same order
function photoUploadHandler({ dir, folder, maxPhotos }) {
  const upload = multer({
    storage: multer.diskStorage({
      destination: dir,
      // random name , never the name from the phone
      filename: (req, file, cb) => cb(null, `${crypto.randomUUID()}${EXTENSIONS[file.mimetype]}`),
    }),
    limits: { fileSize: MAX_FILE_SIZE, files: maxPhotos },
    fileFilter: (req, file, cb) => {
      if (EXTENSIONS[file.mimetype]) return cb(null, true);
      return cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'photos'));
    },
  });

  return (req, res) => {
    upload.array('photos', maxPhotos)(req, res, (err) => {
      if (err) {
        const msg =
          err.code === 'LIMIT_FILE_SIZE'
            ? 'A photo is too large (max 8 MB)'
            : err.code === 'LIMIT_FILE_COUNT'
              ? `You can upload up to ${maxPhotos} photos`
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
      const paths = files.map((f) => `uploads/${folder}/${path.basename(f.path)}`);
      return res.status(200).json({ code: 200, msg: 'Uploaded', data: { paths } });
    });
  };
}

const router = express.Router();

// POST /uploads/listing-photos (marketplace , up to 8)
router.post(
  '/listing-photos',
  verifyFirebaseToken,
  loadUser,
  photoUploadHandler({ dir: LISTINGS_DIR, folder: 'listings', maxPhotos: 8 }),
);

// POST /uploads/community-photos (lost & found posts , adoption listings , up to 5)
router.post(
  '/community-photos',
  verifyFirebaseToken,
  loadUser,
  photoUploadHandler({ dir: COMMUNITY_DIR, folder: 'community', maxPhotos: 5 }),
);

// POST /uploads/pet-photo (one photo , field "photos")
router.post(
  '/pet-photo',
  verifyFirebaseToken,
  loadUser,
  photoUploadHandler({ dir: PETS_DIR, folder: 'pets', maxPhotos: 1 }),
);

// POST /uploads/avatar (the profile photo , field "photos")
router.post(
  '/avatar',
  verifyFirebaseToken,
  loadUser,
  photoUploadHandler({ dir: AVATARS_DIR, folder: 'avatars', maxPhotos: 1 }),
);

module.exports = router;
