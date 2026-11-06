// Builds and configures the Express application (middleware + routes).
// Kept separate from server.js so the app can be imported (e.g. in tests)
// without actually opening a network port.
//
// Every response follows the same shape: { code, msg, data }

const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const petsRoutes = require('./routes/pets.routes');
const tasksRoutes = require('./routes/tasks.routes');
const remindersRoutes = require('./routes/reminders.routes');
const chatRoutes = require('./routes/chat.routes');

const app = express();

// allow requests from any origin (the mobile app / web clients)
app.use(cors());
// parse JSON request bodies into req.body
app.use(express.json());

// health check: GET / tells you the server is up
app.get('/', (req, res) => {
  res.json({ code: 200, msg: 'Smart Pet Care API is running', data: null });
});

// all authentication endpoints live under /auth (see routes/auth.routes.js)
app.use('/auth', authRoutes);
// the signed in user's pets (see routes/pets.routes.js)
app.use('/pets', petsRoutes);
// today's tasks + upcoming appointments (see routes/tasks.routes.js)
app.use('/tasks', tasksRoutes);
// create & manage reminders , calendar , history (see routes/reminders.routes.js)
app.use('/reminders', remindersRoutes);
// PetBot , the AI pet care assistant (see routes/chat.routes.js)
app.use('/chat', chatRoutes);

// unknown route
// registered last, so it only runs when no route above matched
app.use((req, res) => {
  res.status(404).json({ code: 404, msg: 'Not found', data: null });
});

module.exports = app;
