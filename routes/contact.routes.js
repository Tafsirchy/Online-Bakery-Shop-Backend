const express = require('express');
const {
  submitContact,
  getContactMessages,
  updateContactStatus,
  subscribeNewsletter,
} = require('../controllers/contact.controller');
const { protect, authorize } = require('../middleware/auth.middleware');

const router = express.Router();

router.post('/', submitContact);
router.post('/newsletter', subscribeNewsletter);
router.get('/', protect, authorize('admin', 'manager'), getContactMessages);
router.put('/:id/status', protect, authorize('admin', 'manager'), updateContactStatus);

module.exports = router;
