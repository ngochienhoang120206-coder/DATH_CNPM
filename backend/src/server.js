require('dotenv').config();
const http = require('http');
const { Server } = require('socket.io');
const app = require('./app');
const initClassroomSocket = require('./sockets/classroom.socket');

const PORT = process.env.PORT || 5000;
const server = http.createServer(app);

const normalizeOrigin = (url) => (url ? url.trim().replace(/\/+$/, '') : '');

const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:5173',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:5173',
  'https://dath-cnpm-frontend.vercel.app',
  normalizeOrigin(process.env.CLIENT_URL),
  normalizeOrigin(process.env.FRONTEND_URL)
].filter(Boolean);

const isOriginAllowed = (origin) => {
  if (!origin) return true;
  const cleanOrigin = normalizeOrigin(origin);
  if (allowedOrigins.includes(cleanOrigin)) return true;
  if (cleanOrigin.startsWith('https://') && cleanOrigin.endsWith('.vercel.app')) return true;
  return false;
};

const io = new Server(server, {
  cors: {
    origin: (origin, callback) => {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    methods: ['GET', 'POST'],
    credentials: true
  }
});

initClassroomSocket(io);

server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});