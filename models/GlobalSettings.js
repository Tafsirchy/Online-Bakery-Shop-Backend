const mongoose = require('mongoose');

const globalSettingsSchema = new mongoose.Schema({
  singletonKey: {
    type: String,
    default: 'global',
    unique: true,
    immutable: true,
  },
  storeName: {
    type: String,
    default: 'Bakery & Co.',
    trim: true,
  },
  tagline: {
    type: String,
    default: 'Freshly baked artisanal breads, pastries, and cakes made daily in Dhaka.',
    trim: true,
  },
  foundingYear: {
    type: Number,
    default: 2024,
  },
  address: {
    type: String,
    default: '123 Baker Street, Gulshan-2, Dhaka, Bangladesh',
    trim: true,
  },
  phone: {
    type: String,
    default: '+880 1234 567890',
    trim: true,
  },
  whatsapp: {
    type: String,
    default: '+880 1234 567890',
    trim: true,
  },
  email: {
    type: String,
    default: 'hello@bakeryandco.com',
    trim: true,
  },
  hoursWeekday: {
    type: String,
    default: '8:00 AM - 9:00 PM',
    trim: true,
  },
  hoursWeekend: {
    type: String,
    default: '9:00 AM - 10:00 PM',
    trim: true,
  },
  shippingFee: {
    type: Number,
    default: 60,
    min: 0,
  },
  freeShippingThreshold: {
    type: Number,
    default: 1500,
    min: 0,
  },
  deliveryRadiusKm: {
    type: Number,
    default: 15,
    min: 1,
  },
  currencySymbol: {
    type: String,
    default: '৳',
  },
  socialLinks: {
    facebook: { type: String, default: 'https://facebook.com' },
    instagram: { type: String, default: 'https://instagram.com' },
    youtube: { type: String, default: 'https://youtube.com' },
  },
  showOfferSlider: {
    type: Boolean,
    default: false
  },
  offers: [
    {
      title: String,
      description: String,
      couponCode: String,
      discount: {
        type: Number,
        default: 0,
        min: 0,
        max: 100
      },
      minPurchase: {
        type: Number,
        default: 0,
        min: 0
      },
      image: String,
      isActive: {
        type: Boolean,
        default: true
      }
    }
  ]
}, {
  timestamps: true
});

module.exports = mongoose.model('GlobalSettings', globalSettingsSchema);
