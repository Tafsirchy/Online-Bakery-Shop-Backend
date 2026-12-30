const Coupon = require('../models/Coupon');
const GlobalSettings = require('../models/GlobalSettings');
const connectDB = require('../config/db');
const { escapeRegex, pickFields } = require('../middleware/security.middleware');

const ALLOWED_COUPON_FIELDS = ['code', 'discount', 'expiryDate', 'minPurchase', 'usageLimit', 'isActive', 'image'];

// Get all coupons (Admin/Manager)
exports.getCoupons = async (req, res) => {
  try {
    await connectDB();
    const coupons = await Coupon.find().sort('-createdAt');
    res.status(200).json({ success: true, data: coupons });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load coupons' });
  }
};

// Get active public coupons
exports.getPublicCoupons = async (req, res) => {
  try {
    await connectDB();
    const coupons = await Coupon.find({
      isActive: true,
      expiryDate: { $gt: new Date() },
    }).sort('-createdAt');

    const available = coupons.filter((c) => c.usageLimit === null || c.usedCount < c.usageLimit);
    res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.status(200).json({ success: true, data: available });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load coupons' });
  }
};

// Create coupon
exports.createCoupon = async (req, res) => {
  try {
    await connectDB();
    const payload = pickFields(req.body, ALLOWED_COUPON_FIELDS);
    if (payload.usageLimit === '' || payload.usageLimit === undefined) {
      payload.usageLimit = null;
    }
    const coupon = await Coupon.create(payload);
    res.status(201).json({ success: true, data: coupon });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Validate coupon
exports.validateCoupon = async (req, res) => {
  try {
    await connectDB();
    const { code, totalAmount } = req.body || {};
    const cleanCode = typeof code === 'string' ? code.trim() : '';
    if (!cleanCode) {
      return res.status(400).json({ success: false, message: 'Please provide a coupon code' });
    }

    const numericTotal = Number(totalAmount);
    if (!Number.isFinite(numericTotal) || numericTotal < 0) {
      return res.status(400).json({ success: false, message: 'Valid order subtotal is required' });
    }

    const codeRegex = new RegExp(`^${escapeRegex(cleanCode)}$`, 'i');

    let appliedDiscount = 0;
    let requiredMinPurchase = 0;
    let isExpired = false;
    let isExhausted = false;

    const coupon = await Coupon.findOne({ code: { $regex: codeRegex }, isActive: true });

    if (coupon) {
      appliedDiscount = coupon.discount;
      requiredMinPurchase = coupon.minPurchase || 0;
      isExpired = new Date() > new Date(coupon.expiryDate);
      isExhausted = coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit;
    } else {
      const settings = await GlobalSettings.findOne();
      const offer = settings?.offers?.find(
        (o) => o.isActive && o.couponCode && codeRegex.test(o.couponCode)
      );
      if (offer) {
        appliedDiscount = offer.discount || 0;
        requiredMinPurchase = offer.minPurchase || 0;
      } else {
        return res.status(400).json({ success: false, message: 'Invalid or inactive coupon' });
      }
    }

    if (isExpired) {
      return res.status(400).json({ success: false, message: 'Coupon has expired' });
    }
    if (isExhausted) {
      return res.status(400).json({ success: false, message: 'Coupon usage limit has been reached' });
    }
    if (numericTotal < requiredMinPurchase) {
      return res.status(400).json({
        success: false,
        message: `Minimum purchase of ৳${requiredMinPurchase} required for this coupon`,
      });
    }

    res.status(200).json({
      success: true,
      discount: appliedDiscount,
      message: 'Coupon applied successfully',
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Atomic bulk activate / deactivate coupons
exports.bulkUpdateStatus = async (req, res) => {
  try {
    await connectDB();
    const { isActive } = req.body || {};
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive boolean is required' });
    }
    const result = await Coupon.updateMany({}, { $set: { isActive } });
    res.status(200).json({
      success: true,
      modifiedCount: result.modifiedCount,
      message: `All coupons ${isActive ? 'activated' : 'deactivated'} successfully`,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Bulk update failed' });
  }
};

// Update coupon
exports.updateCoupon = async (req, res) => {
  try {
    await connectDB();
    const existing = await Coupon.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Coupon not found' });
    }
    const payload = pickFields(req.body, ALLOWED_COUPON_FIELDS);
    if (payload.usageLimit === '') payload.usageLimit = null;

    const coupon = await Coupon.findByIdAndUpdate(req.params.id, payload, {
      new: true,
      runValidators: true,
    });
    res.status(200).json({ success: true, data: coupon });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Delete coupon
exports.deleteCoupon = async (req, res) => {
  try {
    await connectDB();
    const coupon = await Coupon.findById(req.params.id);
    if (!coupon) {
      return res.status(404).json({ success: false, message: 'Coupon not found' });
    }
    await coupon.deleteOne();
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};
