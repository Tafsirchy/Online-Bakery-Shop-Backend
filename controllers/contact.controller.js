const ContactMessage = require('../models/ContactMessage');
const NewsletterSubscriber = require('../models/NewsletterSubscriber');
const connectDB = require('../config/db');

// Submit public contact form
exports.submitContact = async (req, res) => {
  try {
    await connectDB();
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : 'General Inquiry';
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';

    if (!name || !email || !message) {
      return res.status(400).json({ success: false, message: 'Name, email, and message are required.' });
    }

    const saved = await ContactMessage.create({ name, email, subject, message });
    res.status(201).json({
      success: true,
      message: 'Thanks for reaching out! Our bakery team will reply soon.',
      data: { id: saved._id },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || 'Could not submit your message.' });
  }
};

// Get contact messages (admin/manager)
exports.getContactMessages = async (req, res) => {
  try {
    await connectDB();
    const messages = await ContactMessage.find().sort('-createdAt').limit(200);
    res.status(200).json({ success: true, count: messages.length, data: messages });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load messages' });
  }
};

// Update contact message status (admin/manager)
exports.updateContactStatus = async (req, res) => {
  try {
    await connectDB();
    const { status } = req.body || {};
    if (!['new', 'read', 'replied'].includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status' });
    }
    const updated = await ContactMessage.findByIdAndUpdate(
      req.params.id,
      { $set: { status } },
      { new: true }
    );
    if (!updated) {
      return res.status(404).json({ success: false, message: 'Message not found' });
    }
    res.status(200).json({ success: true, data: updated });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to update message status' });
  }
};

// Subscribe to newsletter
exports.subscribeNewsletter = async (req, res) => {
  try {
    await connectDB();
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }

    const existing = await NewsletterSubscriber.findOne({ email });
    if (existing) {
      if (!existing.isActive) {
        existing.isActive = true;
        await existing.save();
        return res.status(200).json({ success: true, message: 'Welcome back! Your subscription is active again.' });
      }
      return res.status(200).json({ success: true, message: 'You are already subscribed to our bakery journal.' });
    }

    await NewsletterSubscriber.create({ email });
    res.status(201).json({ success: true, message: 'Welcome to the table! You are now subscribed.' });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Subscription failed. Please try again.' });
  }
};
