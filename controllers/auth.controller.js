const User = require('../models/User');
const Product = require('../models/Product');
const jwt = require('jsonwebtoken');
const connectDB = require('../config/db');
const sendEmail = require('../services/mail.service');
const { welcomeEmailTemplate, passwordResetTemplate } = require('../utils/emailTemplates');
const crypto = require('crypto');
const mongoose = require('mongoose');
const { OAuth2Client } = require('google-auth-library');

const normalizeEmail = (value) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
const hasJwtSecret = () => Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.trim());
const ALLOWED_ROLES = ['customer', 'manager', 'admin'];

const getAllowedOrigins = () => {
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);
  const clientUrl = (process.env.CLIENT_URL || '').trim().replace(/\/+$/, '');
  const defaults = ['https://online-bakery-shop-frontend.vercel.app', 'http://localhost:3000'];
  return new Set([...defaults, ...(clientUrl ? [clientUrl] : []), ...envOrigins]);
};

const sendAuthError = (res, err, fallbackMessage) => {
  const message = err?.message || fallbackMessage;

  if (err?.code === 11000 && err?.keyPattern?.email) {
    return res.status(409).json({
      success: false,
      message: 'An account with this email already exists'
    });
  }

  if (err?.name === 'ValidationError') {
    const firstMsg = Object.values(err.errors || {})[0]?.message || message;
    return res.status(400).json({ success: false, message: firstMsg });
  }

  if (
    message.includes('buffering timed out') ||
    message.includes('Server selection timed out') ||
    message.includes('ECONNREFUSED') ||
    message.includes('querySrv')
  ) {
    console.error('Database connectivity error:', message);
    return res.status(503).json({
      success: false,
      message: 'Service temporarily unavailable. Please try again shortly.'
    });
  }

  console.error('Auth error:', message);
  return res.status(500).json({ success: false, message: fallbackMessage });
};

const sendTokenResponse = (user, statusCode, res) => {
  if (!hasJwtSecret()) {
    return res.status(500).json({
      success: false,
      message: 'Server configuration error'
    });
  }

  const token = jwt.sign({ id: user._id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRE || '7d'
  });

  res.status(statusCode).json({
    success: true,
    token,
    user: {
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      phone: user.phone || '',
      address: user.address || ''
    }
  });
};

// @desc    Register user
exports.register = async (req, res) => {
  try {
    await connectDB();

    const { name, email, password } = req.body || {};
    const normalizedName = typeof name === 'string' ? name.trim() : '';
    const normalizedEmail = normalizeEmail(email);

    if (!normalizedName || !normalizedEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({
        success: false,
        message: 'Please provide name, email, and password'
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters'
      });
    }

    const existingUser = await User.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({ success: false, message: 'User already exists with this email' });
    }

    if (!hasJwtSecret()) {
      return res.status(500).json({ success: false, message: 'Server configuration error' });
    }

    const user = await User.create({
      name: normalizedName,
      email: normalizedEmail,
      password,
      role: 'customer'
    });

    await sendEmail({
      email: user.email,
      subject: 'Welcome to Bakery & Co.!',
      html: welcomeEmailTemplate(user.name)
    }).catch((err) => console.error('Welcome email failed:', err.message));

    sendTokenResponse(user, 201, res);
  } catch (err) {
    return sendAuthError(res, err, 'Registration failed');
  }
};

// @desc    Login user
exports.login = async (req, res) => {
  try {
    await connectDB();

    const { email, password } = req.body || {};
    const normalizedEmail = normalizeEmail(email);

    if (!normalizedEmail || typeof password !== 'string' || !password) {
      return res.status(400).json({ success: false, message: 'Please provide an email and password' });
    }

    if (!hasJwtSecret()) {
      return res.status(500).json({ success: false, message: 'Server configuration error' });
    }

    const user = await User.findOne({ email: normalizedEmail }).select('+password');

    if (!user || !(await user.matchPassword(password))) {
      return res.status(401).json({ success: false, message: 'Invalid credentials' });
    }

    sendTokenResponse(user, 200, res);
  } catch (err) {
    return sendAuthError(res, err, 'Login failed');
  }
};

// @desc    Get current logged in user
exports.getMe = async (req, res) => {
  try {
    await connectDB();
    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    res.status(200).json({ success: true, data: user });
  } catch (err) {
    return sendAuthError(res, err, 'Failed to fetch profile');
  }
};

// @desc    Google login (verifies id_token / audience / email_verified)
exports.googleLogin = async (req, res) => {
  try {
    await connectDB();
    const { idToken, code } = req.body || {};
    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

    if (!clientId) {
      return res.status(500).json({ success: false, message: 'Google login is not configured on server' });
    }

    const gClient = new OAuth2Client(clientId, clientSecret);
    let userData;

    if (typeof code === 'string' && code.trim()) {
      if (!clientSecret) {
        return res.status(500).json({ success: false, message: 'Google login is not fully configured on server' });
      }

      const allowedOrigins = getAllowedOrigins();
      const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : '';
      const safeOrigin = allowedOrigins.has(requestOrigin)
        ? requestOrigin
        : (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');

      let safeRedirectUri = `${safeOrigin}/login`;
      if (typeof req.body?.redirectUri === 'string') {
        try {
          const parsed = new URL(req.body.redirectUri);
          const candidateOrigin = parsed.origin.replace(/\/+$/, '');
          if (allowedOrigins.has(candidateOrigin) && (parsed.pathname === '/login' || parsed.pathname === '/register')) {
            safeRedirectUri = `${candidateOrigin}${parsed.pathname}`;
          }
        } catch {
          // fallback to safeRedirectUri
        }
      }

      const exchangeClient = new OAuth2Client(clientId, clientSecret, safeRedirectUri);
      let tokens;
      try {
        const response = await exchangeClient.getToken(code.trim());
        tokens = response.tokens;
      } catch (tokenErr) {
        console.error('Google Token Exchange Error:', tokenErr.message);
        return res.status(401).json({
          success: false,
          message: 'Google authorization code is invalid or expired. Please try again.'
        });
      }

      if (!tokens.id_token) {
        return res.status(401).json({ success: false, message: 'Google did not return a verifiable ID token.' });
      }

      const ticket = await gClient.verifyIdToken({
        idToken: tokens.id_token,
        audience: clientId,
      });
      userData = ticket.getPayload();
    } else if (typeof idToken === 'string' && idToken.trim()) {
      const ticket = await gClient.verifyIdToken({
        idToken: idToken.trim(),
        audience: clientId,
      });
      userData = ticket.getPayload();
    } else {
      return res.status(400).json({ success: false, message: 'Google ID token or authorization code is required' });
    }

    if (!userData?.email || userData.email_verified !== true) {
      return res.status(401).json({ success: false, message: 'Google account email is not verified.' });
    }

    const email = normalizeEmail(userData.email);
    const name = typeof userData.name === 'string' && userData.name.trim() ? userData.name.trim() : email.split('@')[0];

    let user = await User.findOne({ email });

    if (!user) {
      user = await User.create({
        name,
        email,
        password: crypto.randomBytes(24).toString('hex'),
        role: 'customer'
      });

      await sendEmail({
        email: user.email,
        subject: 'Welcome to Bakery & Co.!',
        html: welcomeEmailTemplate(user.name)
      }).catch((err) => console.error('Welcome email failed:', err.message));
    }

    sendTokenResponse(user, 200, res);
  } catch (err) {
    console.error('Google Login Error:', err.message);
    return res.status(401).json({
      success: false,
      message: 'Google sign-in could not be verified. Please try again.'
    });
  }
};

// @desc    Forgot password (prevents email enumeration)
exports.forgotPassword = async (req, res) => {
  try {
    await connectDB();
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(200).json({
        success: true,
        data: 'If an account exists for that email, a password reset link has been sent.'
      });
    }

    const resetToken = user.getResetPasswordToken();
    await user.save({ validateBeforeSave: false });

    const clientUrl = (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const resetUrl = `${clientUrl}/reset-password/${resetToken}`;

    try {
      await sendEmail({
        email: user.email,
        subject: 'Password Reset Request - Bakery & Co.',
        html: passwordResetTemplate(resetUrl)
      });
    } catch (err) {
      console.error('Password reset email failed:', err.message);
      user.resetPasswordToken = undefined;
      user.resetPasswordExpire = undefined;
      await user.save({ validateBeforeSave: false });
      return res.status(500).json({ success: false, message: 'Reset email could not be sent right now. Please try again later.' });
    }

    res.status(200).json({
      success: true,
      data: 'If an account exists for that email, a password reset link has been sent.'
    });
  } catch (err) {
    return sendAuthError(res, err, 'Forgot password failed');
  }
};

// @desc    Reset password
exports.resetPassword = async (req, res) => {
  try {
    await connectDB();
    const rawToken = typeof req.params.resettoken === 'string' ? req.params.resettoken.trim() : '';
    const newPassword = req.body?.password;

    if (!rawToken) {
      return res.status(400).json({ success: false, message: 'Invalid reset token' });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'Password must be at least 8 characters' });
    }

    const resetPasswordToken = crypto
      .createHash('sha256')
      .update(rawToken)
      .digest('hex');

    const user = await User.findOne({
      resetPasswordToken,
      resetPasswordExpire: { $gt: Date.now() }
    }).select('+resetPasswordToken +resetPasswordExpire');

    if (!user) {
      return res.status(400).json({ success: false, message: 'Invalid or expired token' });
    }

    user.password = newPassword;
    user.resetPasswordToken = undefined;
    user.resetPasswordExpire = undefined;
    await user.save();

    sendTokenResponse(user, 200, res);
  } catch (err) {
    return sendAuthError(res, err, 'Reset password failed');
  }
};

// @desc    Update user details
exports.updateDetails = async (req, res) => {
  try {
    await connectDB();
    const fieldsToUpdate = {};
    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      fieldsToUpdate.name = req.body.name.trim();
    }
    if (typeof req.body?.phone === 'string') {
      fieldsToUpdate.phone = req.body.phone.trim();
    }
    if (typeof req.body?.address === 'string') {
      fieldsToUpdate.address = req.body.address.trim();
    }

    const user = await User.findByIdAndUpdate(req.user.id, fieldsToUpdate, {
      new: true,
      runValidators: true
    });

    res.status(200).json({ success: true, data: user });
  } catch (err) {
    return sendAuthError(res, err, 'Failed to update profile');
  }
};

// @desc    Update password
exports.updatePassword = async (req, res) => {
  try {
    await connectDB();
    const { currentPassword, newPassword } = req.body || {};

    if (typeof currentPassword !== 'string' || !currentPassword) {
      return res.status(400).json({ success: false, message: 'Please provide your current password' });
    }

    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return res.status(400).json({ success: false, message: 'New password must be at least 8 characters' });
    }

    const user = await User.findById(req.user.id).select('+password');
    if (!(await user.matchPassword(currentPassword))) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect' });
    }

    user.password = newPassword;
    await user.save();

    sendTokenResponse(user, 200, res);
  } catch (err) {
    return sendAuthError(res, err, 'Failed to update password');
  }
};

// @desc    Get user wishlist
exports.getWishlist = async (req, res) => {
  try {
    await connectDB();
    const user = await User.findById(req.user.id).populate('wishlist');
    res.status(200).json({ success: true, data: user?.wishlist || [] });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load wishlist' });
  }
};

// @desc    Toggle item in wishlist
exports.toggleWishlist = async (req, res) => {
  try {
    await connectDB();
    const productId = req.params.productId;
    if (!mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ success: false, message: 'Invalid product ID' });
    }

    const productExists = await Product.exists({ _id: productId });
    if (!productExists) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const user = await User.findById(req.user.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const isLiked = user.wishlist.some((id) => id.toString() === productId);
    const update = isLiked
      ? { $pull: { wishlist: productId } }
      : { $addToSet: { wishlist: productId } };

    const updatedUser = await User.findByIdAndUpdate(req.user.id, update, { new: true }).populate('wishlist');
    res.status(200).json({ success: true, data: updatedUser.wishlist });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to update wishlist' });
  }
};

// @desc    Merge guest wishlist items into user wishlist on login
exports.mergeWishlist = async (req, res) => {
  try {
    await connectDB();
    const rawIds = Array.isArray(req.body?.productIds) ? req.body.productIds : [];
    const validIds = rawIds.filter((id) => mongoose.Types.ObjectId.isValid(String(id)));
    if (validIds.length === 0) {
      const user = await User.findById(req.user.id).populate('wishlist');
      return res.status(200).json({ success: true, data: user?.wishlist || [] });
    }

    const existingProducts = await Product.find({ _id: { $in: validIds } }).select('_id');
    const verifiedIds = existingProducts.map((p) => p._id);

    const updatedUser = await User.findByIdAndUpdate(
      req.user.id,
      { $addToSet: { wishlist: { $each: verifiedIds } } },
      { new: true }
    ).populate('wishlist');

    res.status(200).json({ success: true, data: updatedUser.wishlist });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to sync wishlist' });
  }
};

// @desc    Get all users (Admin/Manager)
exports.getUsers = async (req, res) => {
  try {
    await connectDB();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const skip = (page - 1) * limit;

    const total = await User.countDocuments();
    const users = await User.find().sort('-createdAt').skip(skip).limit(limit);
    res.status(200).json({ success: true, count: users.length, total, data: users });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch users' });
  }
};

// @desc    Update user role (Admin only)
exports.updateUserRole = async (req, res) => {
  try {
    await connectDB();
    const { role } = req.body || {};

    if (!ALLOWED_ROLES.includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role specified' });
    }

    if (String(req.params.id) === String(req.user.id)) {
      return res.status(400).json({ success: false, message: 'You cannot change your own role' });
    }

    const targetUser = await User.findById(req.params.id);
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (targetUser.role === 'admin' && role !== 'admin') {
      const adminCount = await User.countDocuments({ role: 'admin' });
      if (adminCount <= 1) {
        return res.status(400).json({ success: false, message: 'Cannot demote the last remaining admin' });
      }
    }

    targetUser.role = role;
    await targetUser.save({ validateBeforeSave: false });

    res.status(200).json({ success: true, data: targetUser });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to update user role' });
  }
};

// @desc    Delete user (Admin only)
exports.deleteUser = async (req, res) => {
  try {
    await connectDB();

    if (String(req.params.id) === String(req.user.id)) {
      return res.status(400).json({ success: false, message: 'You cannot delete your own account' });
    }

    const user = await User.findById(req.params.id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (user.role === 'admin') {
      const adminCount = await User.countDocuments({ role: 'admin' });
      if (adminCount <= 1) {
        return res.status(400).json({ success: false, message: 'Cannot delete the last remaining admin' });
      }
    }

    await user.deleteOne();
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to delete user' });
  }
};
