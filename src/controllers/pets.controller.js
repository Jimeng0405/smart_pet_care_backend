// Handlers for the /pets routes.

const pool = require('../config/db');

// convert a database row into the pet object sent back to the client
function toPet(row) {
  return {
    id: Number(row.id),
    name: row.name,
    species: row.species,
    breed: row.breed,
    dob: row.dob,
    photo_url: row.photo_url,
  };
}

// GET /pets : every pet of the signed in user, oldest first (same order as the pet switcher)
async function listPets(req, res) {
  try {
    // to_char keeps dob as 'YYYY-MM-DD' , a JS Date would shift it by the server timezone
    const { rows } = await pool.query(
      `SELECT id, name, species, breed, to_char(dob, 'YYYY-MM-DD') AS dob, photo_url
         FROM pets
        WHERE user_id = $1
        ORDER BY created_at, id`,
      [req.userId],
    );

    return res.status(200).json({ code: 200, msg: 'OK', data: rows.map(toPet) });
  } catch (err) {
    console.error('listPets failed:', err);
    return res.status(500).json({ code: 500, msg: 'Server error. Please try again', data: null });
  }
}

module.exports = { listPets };
