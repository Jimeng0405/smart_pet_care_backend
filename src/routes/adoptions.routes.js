// Routes for Community > Stray Adoption , mounted under /adoptions in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  browseAnimals,
  myAnimals,
  getAnimal,
  createAnimal,
  updateAnimal,
  deleteAnimal,
  applyToAdopt,
  listApplications,
  markAdopted,
} = require('../controllers/adoptions.controller');

const router = express.Router();

// every /adoptions route needs a signed in , synced user
router.use(verifyFirebaseToken, loadUser);

// GET    /adoptions/mine -> animals I posted , before /:id
router.get('/mine', myAnimals);
// GET    /adoptions?species=&gender=&age=&lat=&lng=&within_km=&sort=&page=&limit=
router.get('/', browseAnimals);
// POST   /adoptions
router.post('/', createAnimal);
// GET    /adoptions/:id
router.get('/:id', getAnimal);
// PUT    /adoptions/:id
router.put('/:id', updateAnimal);
// DELETE /adoptions/:id
router.delete('/:id', deleteAnimal);
// POST   /adoptions/:id/apply -> then the app opens the chat with the poster
router.post('/:id/apply', applyToAdopt);
// GET    /adoptions/:id/applications -> the poster only
router.get('/:id/applications', listApplications);
// POST   /adoptions/:id/adopted { adopter_uid? }
router.post('/:id/adopted', markAdopted);

module.exports = router;
