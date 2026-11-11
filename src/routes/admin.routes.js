// Routes for the admin website (smart_pet_care_website) , mounted under /admin in app.js.
// Every route : signed in + users.is_admin (scripts/makeAdmin.js).
// Never blocked by maintenance mode or the feature switches (see middleware/appGate.js).

const express = require('express');
const verifyFirebaseToken = require('../middleware/verifyFirebaseToken');
const loadUser = require('../middleware/loadUser');
const requireAdmin = require('../middleware/requireAdmin');
const places = require('../controllers/adminPlaces.controller');
const users = require('../controllers/admin/users.controller');
const { getStats } = require('../controllers/admin/stats.controller');
const pets = require('../controllers/admin/pets.controller');
const sitters = require('../controllers/admin/sitters.controller');
const community = require('../controllers/admin/community.controller');
const market = require('../controllers/admin/marketplace.controller');
const ai = require('../controllers/admin/ai.controller');

const router = express.Router();
router.use(verifyFirebaseToken, loadUser, requireAdmin);

// A1 : the signed in admin
router.get('/me', users.me);

// A2 : dashboard
router.get('/stats', getStats);

// A3 : users
router.get('/users', users.listUsers);
router.get('/users/:id', users.getUser);
router.patch('/users/:id', users.updateUser);
router.delete('/users/:id', users.deleteUser);
router.post('/users/:id/suspend', users.suspendUser);
router.post('/users/:id/reactivate', users.reactivateUser);
// { type: 'password_reset' | 'verify_email' }
router.post('/users/:id/email', users.sendEmail);

// A4 : pets + vaccinations
router.get('/pets', pets.listPets);
router.get('/pets/:id', pets.getPet);
router.patch('/pets/:id', pets.updatePet);
router.delete('/pets/:id', pets.deletePet);
router.post('/pets/:id/vaccinations', pets.saveVaccination);
router.put('/pets/:id/vaccinations/:vid', pets.saveVaccination);
router.delete('/pets/:id/vaccinations/:vid', pets.deleteVaccination);

// A5 : sitters + reviews
router.get('/sitters', sitters.listSitters);
router.get('/sitters/:id', sitters.getSitter);
router.patch('/sitters/:id', sitters.updateSitter);
router.delete('/reviews/:id', sitters.deleteReview);

// A7 : vet clinics / pet hotels (the places table , filled from TomTom) : list , verify , hide
router.get('/places', places.listPlaces);
router.patch('/places/:id', places.updatePlace);

// A8 : community
router.get('/posts', community.listPosts);
router.get('/posts/:id', community.getPost);
router.patch('/posts/:id', community.updatePost);
router.delete('/posts/:id', community.deletePost);
router.delete('/posts/:id/photos/:photoId', community.deletePostPhoto);
router.get('/adoptions', community.listAdoptions);
router.get('/adoptions/:id', community.getAdoption);
router.patch('/adoptions/:id', community.updateAdoption);
router.delete('/adoptions/:id', community.deleteAdoption);
router.delete('/adoptions/:id/photos/:photoId', community.deleteAdoptionPhoto);
router.get('/adoption-applications', community.listApplications);

// A9 : marketplace
router.get('/listings', market.listListings);
router.get('/listings/:id', market.getListing);
router.patch('/listings/:id', market.updateListing);
router.delete('/listings/:id', market.deleteListing);
router.delete('/listings/:id/photos/:photoId', market.deleteListingPhoto);
router.get('/sellers', market.listSellers);
router.get('/seller-ratings', market.listRatings);
router.delete('/seller-ratings/:id', market.deleteRating);
router.get('/categories', market.listCategories);
router.post('/categories', market.createCategory);
// before /:slug , so "order" is not taken as a slug
router.put('/categories/order', market.reorderCategories);
router.patch('/categories/:slug', market.renameCategory);

// A10 : PetBot
router.get('/faqs', ai.listFaqs);
router.post('/faqs', ai.createFaq);
router.put('/faqs/order', ai.reorderFaqs);
router.patch('/faqs/:id', ai.updateFaq);
router.delete('/faqs/:id', ai.deleteFaq);
router.get('/ai/usage', ai.getUsage);

// A10 + A11 : settings (ai , features , maintenance)
router.get('/settings', ai.getAllSettings);
router.put('/settings/:key', ai.updateSettings);

module.exports = router;
