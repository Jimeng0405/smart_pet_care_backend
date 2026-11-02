// PostgreSQL connection setup.
// Creates a single connection pool from DATABASE_URL in .env.
// Any file that needs the database requires this module and calls pool.query(...).
// Node caches modules, so every require gets the same pool instance.

const { Pool } = require('pg');

// one shared connection pool for the whole app
// the pool opens connections when needed and reuses them between queries
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

module.exports = pool;
