const mongoose = require('mongoose');

const contactMessageSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Please provide your name'],
    trim: true,
    maxlength: 120,
  },
  email: {
    type: String,
    required: [true, 'Please provide your email'],
    trim: true,
    lowercase: true,
    match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Please provide a valid email'],
  },
  subject: {
    type: String,
    trim: true,
    maxlength: 160,
    default: 'General Inquiry',
  },
  message: {
    type: String,
    required: [true, 'Please write a message'],
    trim: true,
    maxlength: 3000,
  },
  status: {
    type: String,
    enum: ['new', 'read', 'replied'],
    default: 'new',
  },
}, {
  timestamps: true,
});

contactMessageSchema.index({ createdAt: -1, status: 1 });

module.exports = mongoose.model('ContactMessage', contactMessageSchema);
