const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const {
  securityHeaders,
  sanitizeBody,
  createRateLimiter,
} = require('./middleware/security.middleware');

// Load environment variables
dotenv.config();

// Attempt initial DB connection (controllers also await connectDB for serverless safety)
connectDB().catch((error) => {
  console.error(`MongoDB connection failed during startup: ${error.message}`);
});

const app = express();
app.set('trust proxy', 1);

// Allowed CORS origins (env-configurable)
const envOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);
const allowedOrigins = new Set([
  'https://online-bakery-shop-frontend.vercel.app',
  'http://localhost:3000',
  ...(process.env.CLIENT_URL ? [process.env.CLIENT_URL.replace(/\/+$/, '')] : []),
  ...envOrigins,
]);

// Security headers & CORS
app.use(securityHeaders);
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.has(origin.replace(/\/+$/, ''))) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

if (process.env.NODE_ENV !== 'production') {
  app.use(morgan('dev'));
}

const { handleStripeWebhook } = require('./controllers/order.controller');
const { protect, authorize } = require('./middleware/auth.middleware');

// Stripe webhook must receive raw body for signature verification
app.post('/api/orders/webhook', express.raw({ type: 'application/json' }), handleStripeWebhook);

// Body parsing & $-operator sanitization
app.use(express.json({ limit: '5mb' }));
app.use(sanitizeBody);

// Rate limiters
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: 'Too many authentication attempts. Please wait a few minutes and try again.',
});
const publicFormLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: 'Too many submissions. Please try again later.',
});

// Routes
const authRoutes = require('./routes/auth.routes');
const productRoutes = require('./routes/product.routes');
const couponRoutes = require('./routes/coupon.routes');
const orderRoutes = require('./routes/order.routes');
const settingsRoutes = require('./routes/settings.routes');
const categoryRoutes = require('./routes/category.routes');
const reviewRoutes = require('./routes/review.routes');
const contactRoutes = require('./routes/contact.routes');

app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api/auth/forgotpassword', authLimiter);
app.use('/api/auth/resetpassword', authLimiter);
app.use('/api/auth/google', authLimiter);
app.use('/api/auth', authRoutes);

app.use('/api/products', productRoutes);
app.use('/api/coupons', couponRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/reviews', reviewRoutes);
app.use('/api/contact', publicFormLimiter, contactRoutes);

// Image upload proxy (Admin/Manager) using configured IMAGEBB_API_KEY
app.post('/api/upload', protect, authorize('admin', 'manager'), async (req, res) => {
  try {
    const apiKey = process.env.IMAGEBB_API_KEY;
    if (!apiKey) {
      return res.status(501).json({ success: false, message: 'Image upload service is not configured on the server.' });
    }
    const base64Image = typeof req.body?.image === 'string' ? req.body.image.replace(/^data:image\/\w+;base64,/, '') : '';
    if (!base64Image) {
      return res.status(400).json({ success: false, message: 'Image data is required.' });
    }
    const body = new URLSearchParams({ key: apiKey, image: base64Image });
    const resp = await fetch('https://api.imgbb.com/1/upload', { method: 'POST', body });
    const result = await resp.json();
    if (!resp.ok || !result?.data?.url) {
      return res.status(400).json({ success: false, message: 'Image upload failed.' });
    }
    res.status(201).json({ success: true, url: result.data.url });
  } catch (err) {
    console.error('Upload error:', err.message);
    res.status(500).json({ success: false, message: 'Image upload failed.' });
  }
});

// Health & readiness endpoint
app.get('/api/health', async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) {
      await connectDB();
    }
  } catch (err) {
    console.error('Health check DB connect error:', err.message);
  }
  const dbReady = mongoose.connection.readyState === 1;
  res.status(dbReady ? 200 : 503).json({
    status: dbReady ? 'ok' : 'degraded',
    db: dbReady ? 'connected' : 'disconnected',
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// Basic Route
app.get('/', (req, res) => {
  res.send('Online Bakery Shop API is running...');
});

// 404 JSON Handler
app.use((req, res) => {
  res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.originalUrl}` });
});

// Global Error Handler (never leaks stack traces)
app.use((err, req, res, _next) => {
  console.error('Unhandled API Error:', err.message);
  const status = err.statusCode || err.status || 500;
  res.status(status).json({
    success: false,
    message: process.env.NODE_ENV === 'production' && status === 500
      ? 'Internal server error'
      : err.message || 'Internal server error',
  });
});

// Port
const PORT = process.env.PORT || 5000;

if (process.env.VERCEL !== '1') {
  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
}

module.exports = app;
