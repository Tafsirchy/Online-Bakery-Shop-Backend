const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.ObjectId,
    ref: 'User',
    required: true
  },
  products: [
    {
      productId: {
        type: mongoose.Schema.ObjectId,
        ref: 'Product',
        required: true
      },
      name: String,
      quantity: {
        type: Number,
        required: true
      },
      price: {
        type: Number,
        required: true
      },
      image: {
        type: String,
        default: ''
      }
    }
  ],
  totalPrice: {
    type: Number,
    required: true
  },
  shippingFee: {
    type: Number,
    default: 0
  },
  discount: {
    type: Number,
    default: 0
  },
  finalPrice: {
    type: Number,
    required: true
  },
  paymentMethod: {
    type: String,
    enum: ['Stripe', 'COD'],
    required: true
  },
  paymentStatus: {
    type: String,
    enum: ['Pending', 'Paid', 'Failed', 'Refunded'],
    default: 'Pending'
  },
  status: {
    type: String,
    enum: ['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled'],
    default: 'Pending'
  },
  couponCode: {
    type: String,
    default: ''
  },
  fulfillmentType: {
    type: String,
    enum: ['delivery', 'pickup'],
    default: 'delivery'
  },
  deliverySlot: {
    type: String,
    default: ''
  },
  orderNotes: {
    type: String,
    maxlength: 500,
    default: ''
  },
  shippingAddress: {
    street: String,
    city: String,
    zipCode: String,
    country: String,
    phone: String
  },
  trackingId: {
    type: String,
    unique: true
  },
  stripeSessionId: {
    type: String,
    default: null
  },
  stripeEventIds: {
    type: [String],
    default: [],
    select: false
  },
  inventoryUpdated: {
    type: Boolean,
    default: false
  }
}, {
  timestamps: true
});

orderSchema.index({ userId: 1, createdAt: -1 });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ stripeSessionId: 1 });

module.exports = mongoose.model('Order', orderSchema);
