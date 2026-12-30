const Product = require('../models/Product');
const connectDB = require('../config/db');
const { escapeRegex, pickFields } = require('../middleware/security.middleware');
const mongoose = require('mongoose');

const roundPrice = (value) => Number(Number(value).toFixed(2));
const ALLOWED_FILTER_FIELDS = new Set(['category', 'isFeatured', 'price', 'stock', 'averageRating', 'isGlobalOffer']);
const ALLOWED_SORT_FIELDS = new Set(['price', '-price', 'createdAt', '-createdAt', 'name', '-name', 'averageRating', '-averageRating', 'stock', '-stock']);
const ALLOWED_PRODUCT_FIELDS = [
  'name', 'description', 'price', 'discountPrice', 'category',
  'images', 'stock', 'ingredients', 'healthBenefits', 'allergens', 'isFeatured'
];

const validateProductPayload = (data, isUpdate = false) => {
  if (!isUpdate || data.price !== undefined) {
    const p = Number(data.price);
    if (!Number.isFinite(p) || p < 0) return 'Price must be a non-negative number';
    data.price = p;
  }
  if (data.discountPrice !== undefined) {
    const dp = Number(data.discountPrice);
    if (!Number.isFinite(dp) || dp < 0) return 'Discount price must be a non-negative number';
    if (data.price !== undefined && dp > 0 && dp >= data.price) {
      return 'Discount price must be less than the regular price';
    }
    data.discountPrice = dp;
  }
  if (data.stock !== undefined) {
    const s = Math.floor(Number(data.stock));
    if (!Number.isFinite(s) || s < 0) return 'Stock must be a non-negative integer';
    data.stock = s;
  }
  return null;
};

// Get all products (allowlisted filters, escaped search, accurate filtered total)
exports.getProducts = async (req, res) => {
  try {
    await connectDB();

    const mongoFilters = {};
    const bracketOperatorRegex = /^([a-zA-Z]+)\[(gt|gte|lt|lte|in)\]$/;

    for (const [rawKey, rawValue] of Object.entries(req.query)) {
      const key = String(rawKey || '');
      if (['select', 'sort', 'page', 'limit', 'search'].includes(key)) continue;

      const bracketMatch = key.match(bracketOperatorRegex);
      let finalValue = rawValue;
      if (rawValue === 'true') finalValue = true;
      if (rawValue === 'false') finalValue = false;

      if (bracketMatch) {
        const [, field, op] = bracketMatch;
        if (!ALLOWED_FILTER_FIELDS.has(field)) continue;

        if (!mongoFilters[field] || typeof mongoFilters[field] !== 'object') {
          mongoFilters[field] = {};
        }

        if (op === 'in') {
          mongoFilters[field][`$${op}`] = String(finalValue)
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean);
        } else {
          const maybeNumber = Number(finalValue);
          if (!Number.isNaN(maybeNumber)) {
            mongoFilters[field][`$${op}`] = maybeNumber;
          }
        }
        continue;
      }

      if (!ALLOWED_FILTER_FIELDS.has(key)) continue;
      if (key === 'category' && typeof rawValue === 'string') {
        mongoFilters.category = rawValue.trim();
      } else if (typeof finalValue === 'boolean') {
        mongoFilters[key] = finalValue;
      } else {
        const maybeNumber = Number(finalValue);
        mongoFilters[key] = Number.isNaN(maybeNumber) ? String(finalValue) : maybeNumber;
      }
    }

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const searchRegex = new RegExp(escapeRegex(req.query.search.trim()), 'i');
      mongoFilters.$or = [{ name: searchRegex }, { description: searchRegex }];
    }

    let query = Product.find(mongoFilters);

    if (typeof req.query.select === 'string' && req.query.select.trim()) {
      const safeFields = req.query.select
        .split(',')
        .map((f) => f.trim())
        .filter((f) => /^[a-zA-Z0-9_]+$/.test(f))
        .join(' ');
      if (safeFields) query = query.select(safeFields);
    }

    if (typeof req.query.sort === 'string' && ALLOWED_SORT_FIELDS.has(req.query.sort.trim())) {
      query = query.sort(req.query.sort.trim());
    } else {
      query = query.sort('-createdAt');
    }

    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 10));
    const startIndex = (page - 1) * limit;
    const endIndex = page * limit;

    const [total, products] = await Promise.all([
      Product.countDocuments(mongoFilters),
      query.skip(startIndex).limit(limit),
    ]);

    const pagination = {};
    if (endIndex < total) pagination.next = { page: page + 1, limit };
    if (startIndex > 0) pagination.prev = { page: page - 1, limit };

    res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.status(200).json({
      success: true,
      count: products.length,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      pagination,
      data: products,
    });
  } catch (err) {
    console.error('Get Products Error:', err.message);
    res.status(500).json({ success: false, message: 'Failed to load products' });
  }
};

// Get single product
exports.getProduct = async (req, res) => {
  try {
    await connectDB();
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid product ID format' });
    }
    const product = await Product.findById(req.params.id).populate('reviews');
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    res.status(200).json({ success: true, data: product });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch product' });
  }
};

// Create new product
exports.createProduct = async (req, res) => {
  try {
    await connectDB();
    const payload = pickFields(req.body, ALLOWED_PRODUCT_FIELDS);
    const validationErr = validateProductPayload(payload, false);
    if (validationErr) {
      return res.status(400).json({ success: false, message: validationErr });
    }
    const product = await Product.create(payload);
    res.status(201).json({ success: true, data: product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Update product
exports.updateProduct = async (req, res) => {
  try {
    await connectDB();
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid product ID format' });
    }
    let product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    const payload = pickFields(req.body, ALLOWED_PRODUCT_FIELDS);
    const validationErr = validateProductPayload(payload, true);
    if (validationErr) {
      return res.status(400).json({ success: false, message: validationErr });
    }
    if (payload.discountPrice > 0 && payload.price === undefined && payload.discountPrice >= product.price) {
      return res.status(400).json({ success: false, message: 'Discount price must be less than the regular price' });
    }

    product = await Product.findByIdAndUpdate(req.params.id, payload, {
      new: true,
      runValidators: true,
    });
    res.status(200).json({ success: true, data: product });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Delete product (triggers Mongoose 9 deleteOne cascade hook cleanly)
exports.deleteProduct = async (req, res) => {
  try {
    await connectDB();
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid product ID format' });
    }
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }
    await product.deleteOne();
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Apply or clear product offer
exports.applyProductOffer = async (req, res) => {
  try {
    await connectDB();
    const { discountPercent, clear } = req.body || {};
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (clear) {
      product.discountPrice = 0;
      product.isGlobalOffer = false;
      await product.save();
      return res.status(200).json({ success: true, data: product, message: 'Product offer removed' });
    }

    const safePercent = Number(discountPercent);
    if (!Number.isFinite(safePercent) || safePercent <= 0 || safePercent >= 100) {
      return res.status(400).json({ success: false, message: 'Discount percent must be between 1 and 99' });
    }

    const discounted = roundPrice(product.price - (product.price * safePercent) / 100);
    product.discountPrice = discounted > 0 ? discounted : 0;
    product.isGlobalOffer = false;
    await product.save();

    res.status(200).json({ success: true, data: product, message: 'Product offer applied successfully' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Apply or clear global offer using bulkWrite
exports.applyGlobalOffer = async (req, res) => {
  try {
    await connectDB();
    const { discountPercent, category, clear } = req.body || {};
    if (typeof category !== 'string' || !category.trim()) {
      return res.status(400).json({ success: false, message: 'Category is required' });
    }

    const products = await Product.find({ category: category.trim() });

    if (clear) {
      const ops = products
        .filter((p) => p.isGlobalOffer)
        .map((p) => ({
          updateOne: {
            filter: { _id: p._id },
            update: {
              $set: {
                discountPrice: p.previousDiscountPrice || 0,
                previousDiscountPrice: 0,
                isGlobalOffer: false,
              },
            },
          },
        }));

      if (ops.length > 0) await Product.bulkWrite(ops);
      return res.status(200).json({
        success: true,
        message: `Global offer cleared for ${category}. Previous offers restored.`,
        modifiedCount: ops.length,
      });
    }

    const safePercent = Number(discountPercent);
    if (!Number.isFinite(safePercent) || safePercent <= 0 || safePercent >= 100) {
      return res.status(400).json({ success: false, message: 'Discount percent must be between 1 and 99' });
    }

    const ops = products.map((p) => {
      const discounted = roundPrice(p.price - (p.price * safePercent) / 100);
      return {
        updateOne: {
          filter: { _id: p._id },
          update: {
            $set: {
              previousDiscountPrice: p.isGlobalOffer ? p.previousDiscountPrice : (p.discountPrice || 0),
              discountPrice: discounted > 0 ? discounted : 0,
              isGlobalOffer: true,
            },
          },
        },
      };
    });

    if (ops.length > 0) await Product.bulkWrite(ops);

    res.status(200).json({
      success: true,
      message: `Global offer of ${safePercent}% applied to ${products.length} ${category} products`,
      count: products.length,
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};
