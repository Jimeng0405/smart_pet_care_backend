// Routes for pets, mounted under /pets in app.js.

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const {
  listPets,
  getPet,
  createPet,
  updatePet,
  deletePet,
  listVaccinations,
  saveVaccination,
  deleteVaccination,
} = require('../controllers/pets.controller');

const router = express.Router();

// every route needs a signed in user
router.use(verifyFirebaseToken, loadUser);

// GET /pets -> the signed in user's pets
router.get('/', listPets);
router.post('/', createPet);
router.get('/:id', getPet);
// only the fields sent , exp : { lost: true , lost_message: "..." }
router.put('/:id', updatePet);
// the pet + its reminders + vaccinations
router.delete('/:id', deletePet);

// vaccination records of one pet
router.get('/:id/vaccinations', listVaccinations);
router.post('/:id/vaccinations', saveVaccination);
router.put('/:id/vaccinations/:vid', saveVaccination);
router.delete('/:id/vaccinations/:vid', deleteVaccination);

module.exports = router;
