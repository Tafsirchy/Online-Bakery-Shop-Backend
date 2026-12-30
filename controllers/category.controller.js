const Category = require('../models/Category');
const Product = require('../models/Product');
const connectDB = require('../config/db');
const { pickFields } = require('../middleware/security.middleware');

const ALLOWED_CATEGORY_FIELDS = ['name', 'description', 'image', 'isActive', 'isFeatured', 'order'];

// Get active categories with live product counts
exports.getCategories = async (req, res) => {
  try {
    await connectDB();
    const [categories, productCounts] = await Promise.all([
      Category.find({ isActive: true }).sort('order name').lean(),
      Product.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
    ]);
    const countMap = new Map(productCounts.map((c) => [c._id, c.count]));
    const enriched = categories.map((cat) => ({
      ...cat,
      productCount: countMap.get(cat.name) || 0,
    }));
    res.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.status(200).json({ success: true, data: enriched });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load categories' });
  }
};

// Get all categories (Admin) with live product counts
exports.getAdminCategories = async (req, res) => {
  try {
    await connectDB();
    const [categories, productCounts] = await Promise.all([
      Category.find().sort('order name').lean(),
      Product.aggregate([{ $group: { _id: '$category', count: { $sum: 1 } } }]),
    ]);
    const countMap = new Map(productCounts.map((c) => [c._id, c.count]));
    const enriched = categories.map((cat) => ({
      ...cat,
      productCount: countMap.get(cat.name) || 0,
    }));
    res.set('Cache-Control', 'no-store');
    res.status(200).json({ success: true, data: enriched });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load categories' });
  }
};

// Get single category
exports.getCategory = async (req, res) => {
  try {
    await connectDB();
    const category = await Category.findById(req.params.id);
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }
    res.status(200).json({ success: true, data: category });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch category' });
  }
};

// Create category
exports.createCategory = async (req, res) => {
  try {
    await connectDB();
    const payload = pickFields(req.body, ALLOWED_CATEGORY_FIELDS);
    const category = await Category.create(payload);
    res.status(201).json({ success: true, data: category });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Update category (cascades rename to Product.category to prevent orphans)
exports.updateCategory = async (req, res) => {
  try {
    await connectDB();
    const existing = await Category.findById(req.params.id);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const oldName = existing.name;
    const payload = pickFields(req.body, ALLOWED_CATEGORY_FIELDS);
    const category = await Category.findByIdAndUpdate(req.params.id, payload, {
      new: true,
      runValidators: true,
    });

    if (category && oldName !== category.name) {
      await Product.updateMany({ category: oldName }, { $set: { category: category.name } });
    }

    res.status(200).json({ success: true, data: category });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Delete category
exports.deleteCategory = async (req, res) => {
  try {
    await connectDB();
    const category = await Category.findById(req.params.id);
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    const productsCount = await Product.countDocuments({ category: category.name });
    if (productsCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete category while ${productsCount} products are using it.`,
      });
    }

    await category.deleteOne();
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};
