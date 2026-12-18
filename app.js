require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const helmet = require('helmet');
const storeRoutes = require('./routes/storeRoutes');
const storeController = require('./controllers/storeController');
const { apiLimiter } = require('./middlewares/rateLimiter');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');
const { getDBStatus } = require('./config/db');

const app = express();
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: '*', methods: ['GET','POST','PUT','DELETE','OPTIONS'],
  allowedHeaders: ['Content-Type','Authorization','X-Requested-With'] }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use('/api/', apiLimiter);

app.get('/api/health', (req, res) => res.status(200).json({
  success: true, status: 'online', app: 'Riyad Store', version: '2.0.0',
  timestamp: new Date().toISOString(), database: getDBStatus(),
}));
app.use('/api/store', storeRoutes);
app.get('/raw/:id', storeController.getRawCode);

// New store homepage design (static, wired to /api/store)
app.use(express.static(path.join(__dirname, 'public')));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Serve built frontend (vite build -> dist/) with SPA fallback
const distDir = path.join(__dirname, 'dist');
if (fs.existsSync(path.join(distDir, 'index.html'))) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/raw/')) return next();
    return res.sendFile(path.join(distDir, 'index.html'));
  });
} else {
  app.use(express.static(path.join(__dirname, 'public')));
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'public', 'upload.html')));
}

app.use(notFoundHandler);
app.use(errorHandler);
module.exports = app;
