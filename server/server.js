/*
 * Face Authentication Demo - Server entrypoint
 * Topic 2 - BMTT N01 G04 (52300199, 52300200, 52300209)
 */
require('dotenv').config();

const path = require('node:path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');

const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

// Khi chay sau reverse proxy (nginx, Caddy), can trust X-Forwarded-* headers
// de req.ip lay duoc IP client thuc su (cho rate limiter va audit log).
// '1' = tin tuong 1 lop proxy. Production multi-tier nen chinh lai cu the.
app.set('trust proxy', 1);

// Helmet - bat CSP cho phep models cua face-api.js (cung domain), inline script
// duoc cho phep o muc thap nhat de don gian cho demo. Production nen siet chat hon.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", 'https://cdn.jsdelivr.net'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
      imgSrc: ["'self'", 'data:', 'blob:'],
      mediaSrc: ["'self'", 'blob:'],
      connectSrc: ["'self'"],
      workerSrc: ["'self'", 'blob:']
    }
  },
  crossOriginEmbedderPolicy: false
}));
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());
app.use(morgan('dev'));

// API
app.use('/api', authRoutes);
app.use('/api/admin', adminRoutes);

// favicon.ico alias -> SVG (browsers tu request /favicon.ico, tranh 404 noise)
app.get('/favicon.ico', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'favicon.svg'));
});

// Static frontend
app.use(express.static(path.join(__dirname, '..', 'public')));

// SPA-style fallback for known pages
app.get(['/register', '/login', '/dashboard', '/admin', '/attack-demo', '/how-it-works'], (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', `${req.path.replace('/', '')}.html`));
});

// 404 cho API
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

app.listen(PORT, () => {
  console.log('========================================================');
  console.log('  Face Authentication Demo - BMTT N01 G04');
  console.log('  Topic 2: Face Authentication for Web Applications');
  console.log('--------------------------------------------------------');
  console.log(`  Listening on  : http://localhost:${PORT}`);
  console.log(`  Threshold     : ${process.env.FACE_MATCH_THRESHOLD || '0.45'}`);
  console.log(`  Liveness req. : ${process.env.REQUIRE_LIVENESS || 'true'}`);
  console.log('========================================================');
});
