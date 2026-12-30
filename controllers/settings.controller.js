const GlobalSettings = require('../models/GlobalSettings');
const connectDB = require('../config/db');
const { pickFields } = require('../middleware/security.middleware');

const ALLOWED_SETTINGS_FIELDS = [
  'storeName',
  'tagline',
  'foundingYear',
  'address',
  'phone',
  'whatsapp',
  'email',
  'hoursWeekday',
  'hoursWeekend',
  'shippingFee',
  'freeShippingThreshold',
  'deliveryRadiusKm',
  'currencySymbol',
  'socialLinks',
  'showOfferSlider',
  'offers',
];

const getOrCreateSettings = async () => {
  return GlobalSettings.findOneAndUpdate(
    { singletonKey: 'global' },
    { $setOnInsert: { singletonKey: 'global' } },
    { new: true, upsert: true, setDefaultsOnInsert: true }
  );
};

// Get global settings (singleton upsert)
exports.getSettings = async (req, res) => {
  try {
    await connectDB();
    const settings = await getOrCreateSettings();
    res.status(200).json({ success: true, data: settings });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load store settings' });
  }
};

// Update global settings (admin/manager)
exports.updateSettings = async (req, res) => {
  try {
    await connectDB();
    const payload = pickFields(req.body, ALLOWED_SETTINGS_FIELDS);
    if (payload.shippingFee !== undefined && Number(payload.shippingFee) < 0) {
      return res.status(400).json({ success: false, message: 'Shipping fee cannot be negative' });
    }
    if (payload.freeShippingThreshold !== undefined && Number(payload.freeShippingThreshold) < 0) {
      return res.status(400).json({ success: false, message: 'Free shipping threshold cannot be negative' });
    }

    const settings = await GlobalSettings.findOneAndUpdate(
      { singletonKey: 'global' },
      { $set: payload },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
    );

    res.status(200).json({ success: true, data: settings });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};
