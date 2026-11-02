// One-off setup script: creates the database tables.
// Usage: node scripts/initDb.js
// Reads db/schema.sql and executes it against the database in DATABASE_URL,
// then closes the connection pool so the script can exit.

// load .env so DATABASE_URL is available to the pool
require('dotenv').config();
const fs = require('fs');
const path = require('path');
// reuse the same pool the app uses
const pool = require('../src/config/db');

// run db/schema.sql against DATABASE_URL
async function main() {
  // read the whole schema file as one string (path is relative to this script, not the cwd)
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  // pg can run multiple statements in a single query when no parameters are passed
  await pool.query(sql);
  console.log('Database schema is ready');
  // close all connections, otherwise node keeps running
  await pool.end();
}

// any error (bad SQL, can't connect, ...) is printed and exits with a failure code
main().catch((err) => {
  console.error('Database init failed:', err.message);
  process.exit(1);
});
