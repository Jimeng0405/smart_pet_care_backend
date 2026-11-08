// Routes for Community > Lost & Found , mounted under /lost-found in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  browsePosts,
  myPosts,
  getPost,
  createPost,
  updatePost,
  deletePost,
  markReunited,
} = require('../controllers/lostFound.controller');

const router = express.Router();

// every /lost-found route needs a signed in , synced user
router.use(verifyFirebaseToken, loadUser);

// GET    /lost-found/mine -> my posts (active + reunited) , before /:id
router.get('/mine', myPosts);
// GET    /lost-found?species=&last_seen_days=&lat=&lng=&within_km=&sort=&page=&limit=
router.get('/', browsePosts);
// POST   /lost-found
router.post('/', createPost);
// GET    /lost-found/:id
router.get('/:id', getPost);
// PUT    /lost-found/:id
router.put('/:id', updatePost);
// DELETE /lost-found/:id
router.delete('/:id', deletePost);
// POST   /lost-found/:id/reunited
router.post('/:id/reunited', markReunited);

module.exports = router;
