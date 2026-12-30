const Order = require('../models/Order');
const Product = require('../models/Product');
const Coupon = require('../models/Coupon');
const GlobalSettings = require('../models/GlobalSettings');
const User = require('../models/User');
const sendEmail = require('../services/mail.service');
const { orderConfirmationTemplate, orderStatusUpdateTemplate } = require('../utils/emailTemplates');
const { escapeRegex } = require('../middleware/security.middleware');
const mongoose = require('mongoose');
const crypto = require('crypto');
const connectDB = require('../config/db');
const Stripe = require('stripe');

const ALLOWED_STATUS_TRANSITIONS = {
  Pending: ['Pending', 'Processing', 'Shipped', 'Delivered', 'Cancelled'],
  Processing: ['Processing', 'Shipped', 'Delivered', 'Cancelled'],
  Shipped: ['Shipped', 'Delivered', 'Cancelled'],
  Delivered: ['Delivered'],
  Cancelled: ['Cancelled'],
};

const sendOrderConfirmation = async (user, order) => {
  if (!user?.email) return;
  try {
    await sendEmail({
      email: user.email,
      subject: 'Order Confirmed - Bakery & Co.',
      html: orderConfirmationTemplate(user, order)
    });
  } catch (err) {
    console.error('Order confirmation email could not be sent:', err.message);
  }
};

const getStripeClient = () => {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  return new Stripe(process.env.STRIPE_SECRET_KEY);
};

const buildOrderTrackingId = () => `BAK-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

const toSafeNumber = (value, defaultValue = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : defaultValue;
};

const isValidObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || ''));

const getShippingConfig = async () => {
  const settings = await GlobalSettings.findOne();
  return {
    shippingFee: settings?.shippingFee ?? 60,
    freeShippingThreshold: settings?.freeShippingThreshold ?? 1500,
    settings,
  };
};

// Shared coupon lookup across Coupon collection and GlobalSettings.offers
const resolveCouponDiscount = async (rawCode, subtotal) => {
  const cleanCode = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!cleanCode) return { code: '', discountAmount: 0, discountPercent: 0, couponId: null };

  const codeRegex = new RegExp(`^${escapeRegex(cleanCode)}$`, 'i');
  const coupon = await Coupon.findOne({ code: { $regex: codeRegex }, isActive: true });

  if (coupon) {
    const expired = new Date() > new Date(coupon.expiryDate);
    const exhausted = coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit;
    if (!expired && !exhausted && subtotal >= (coupon.minPurchase || 0)) {
      const pct = Math.min(100, Math.max(0, toSafeNumber(coupon.discount, 0)));
      return {
        code: coupon.code,
        discountPercent: pct,
        discountAmount: Number(((subtotal * pct) / 100).toFixed(2)),
        couponId: coupon._id,
      };
    }
    return { code: '', discountAmount: 0, discountPercent: 0, couponId: null };
  }

  const settings = await GlobalSettings.findOne();
  const offer = settings?.offers?.find((o) => o.isActive && o.couponCode && codeRegex.test(o.couponCode));
  if (offer && subtotal >= (offer.minPurchase || 0)) {
    const pct = Math.min(100, Math.max(0, toSafeNumber(offer.discount, 0)));
    return {
      code: String(offer.couponCode).toUpperCase(),
      discountPercent: pct,
      discountAmount: Number(((subtotal * pct) / 100).toFixed(2)),
      couponId: null,
    };
  }

  return { code: '', discountAmount: 0, discountPercent: 0, couponId: null };
};

const validateShippingAddress = (addr, fulfillmentType = 'delivery') => {
  if (fulfillmentType === 'pickup') {
    return {
      street: 'In-Store Pickup',
      city: 'Dhaka',
      zipCode: '1212',
      country: 'Bangladesh',
      phone: typeof addr?.phone === 'string' ? addr.phone.trim() : '',
    };
  }
  const street = typeof addr?.street === 'string' ? addr.street.trim() : '';
  const city = typeof addr?.city === 'string' ? addr.city.trim() : '';
  const zipCode = typeof addr?.zipCode === 'string' ? addr.zipCode.trim() : '';
  const phone = typeof addr?.phone === 'string' ? addr.phone.trim() : '';
  const country = typeof addr?.country === 'string' && addr.country.trim() ? addr.country.trim() : 'Bangladesh';

  if (!street || !city || !phone) {
    throw new Error('Please provide street address, city, and phone number');
  }
  return { street, city, zipCode, country, phone };
};

const normalizeOrderProducts = async (rawProducts = []) => {
  if (!Array.isArray(rawProducts) || rawProducts.length === 0) {
    throw new Error('No order items');
  }

  const quantitiesByProductId = new Map();
  const invalidProductIds = [];

  for (const rawItem of rawProducts) {
    const productId = String(rawItem?.productId || '').trim();
    const quantity = Math.floor(toSafeNumber(rawItem?.quantity, 0));

    if (!isValidObjectId(productId)) {
      invalidProductIds.push(productId || 'unknown');
      continue;
    }
    if (quantity < 1 || quantity > 100) {
      throw new Error(`Invalid quantity for product ${productId}`);
    }
    quantitiesByProductId.set(productId, (quantitiesByProductId.get(productId) || 0) + quantity);
  }

  if (invalidProductIds.length > 0) {
    throw new Error('One or more items in your cart are invalid');
  }

  const productIds = [...quantitiesByProductId.keys()];
  const dbProducts = await Product.find({ _id: { $in: productIds } }).select('name price discountPrice images stock');
  const dbProductMap = new Map(dbProducts.map((product) => [String(product._id), product]));

  const orderProducts = [];
  const unavailableItems = [];
  let subtotal = 0;

  for (const productId of productIds) {
    const product = dbProductMap.get(productId);
    const quantity = quantitiesByProductId.get(productId);

    if (!product) {
      unavailableItems.push({ productId, name: 'Removed item', reason: 'not_found' });
      continue;
    }

    const currentStock = toSafeNumber(product.stock, 0);
    if (currentStock < quantity) {
      unavailableItems.push({
        productId,
        name: product.name,
        reason: currentStock <= 0 ? 'out_of_stock' : 'insufficient_stock',
        availableStock: currentStock,
      });
      continue;
    }

    const unitPrice = toSafeNumber(product.discountPrice, 0) > 0
      ? toSafeNumber(product.discountPrice, 0)
      : toSafeNumber(product.price, 0);

    if (unitPrice <= 0) {
      throw new Error(`Invalid price for ${product.name}`);
    }

    subtotal += unitPrice * quantity;
    orderProducts.push({
      productId: product._id,
      name: product.name,
      quantity,
      price: unitPrice,
      image: product.images?.[0] || '',
    });
  }

  if (orderProducts.length === 0 || unavailableItems.length > 0) {
    const summary = unavailableItems.map((i) => `${i.name}${i.availableStock !== undefined ? ` (${i.availableStock} left)` : ''}`).join(', ');
    const err = new Error(unavailableItems.length > 0
      ? `Some items are unavailable: ${summary}. Please update your cart and try again.`
      : 'No valid products available for checkout');
    err.unavailableItems = unavailableItems;
    throw err;
  }

  return { orderProducts, subtotal: Number(subtotal.toFixed(2)) };
};

// Atomic stock decrement with rollback if any item fails stock check
const decrementStockAtomic = async (products = []) => {
  const decremented = [];
  try {
    for (const item of products) {
      const updated = await Product.findOneAndUpdate(
        { _id: item.productId, stock: { $gte: item.quantity } },
        { $inc: { stock: -item.quantity } },
        { new: true }
      );
      if (!updated) {
        throw new Error(`Insufficient stock for ${item.name}`);
      }
      decremented.push(item);
    }
  } catch (err) {
    // Roll back any already-decremented items
    await Promise.all(
      decremented.map((item) =>
        Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } })
      )
    );
    throw err;
  }
};

const restoreStockAtomic = async (products = []) => {
  await Promise.all(
    products.map((item) =>
      Product.findByIdAndUpdate(item.productId, { $inc: { stock: item.quantity } })
    )
  );
};

const buildStripeLineItems = ({ orderProducts = [], chargeAmount = 0, shippingFee = 0, discountAmount = 0 }) => {
  const description = [
    `${orderProducts.length} item(s)`,
    `Shipping: ৳${shippingFee.toFixed(2)}`,
    `Discount: ৳${discountAmount.toFixed(2)}`,
  ].join(' | ');

  return [{
    price_data: {
      currency: 'bdt',
      product_data: {
        name: 'Bakery & Co. Order',
        description,
      },
      unit_amount: Math.round(Number(chargeAmount || 0) * 100),
    },
    quantity: 1,
  }];
};

// Stripe webhook handler
exports.handleStripeWebhook = async (req, res) => {
  try {
    await connectDB();
    const stripe = getStripeClient();
    if (!stripe) return res.status(500).send('Stripe is not configured on server');

    const signature = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) return res.status(500).send('Stripe webhook secret is not configured');

    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (err) {
      console.error(`Stripe webhook signature verification failed: ${err.message}`);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    const session = event.data.object;
    const orderId = session?.metadata?.orderId;
    if (!orderId || !isValidObjectId(orderId)) {
      return res.status(200).json({ received: true, skipped: true });
    }

    if (event.type === 'checkout.session.expired' || event.type === 'payment_intent.payment_failed') {
      await Order.findOneAndUpdate(
        { _id: orderId, paymentStatus: 'Pending' },
        { $set: { paymentStatus: 'Failed', status: 'Cancelled' } }
      );
      return res.status(200).json({ received: true });
    }

    if (event.type === 'charge.refunded') {
      await Order.findByIdAndUpdate(orderId, { $set: { paymentStatus: 'Refunded' } });
      return res.status(200).json({ received: true });
    }

    if (event.type === 'checkout.session.completed') {
      if (session.payment_status !== 'paid' || String(session.currency || '').toLowerCase() !== 'bdt') {
        return res.status(200).json({ received: true, skipped: true });
      }

      const order = await Order.findById(orderId).select('+stripeEventIds');
      if (!order || order.status === 'Cancelled') {
        return res.status(200).json({ received: true, skipped: true });
      }
      if (order.stripeEventIds?.includes(event.id)) {
        return res.status(200).json({ received: true, duplicate: true });
      }

      const expectedAmount = Math.round(toSafeNumber(order.finalPrice, 0) * 100);
      if (session.amount_total !== expectedAmount) {
        console.error(`Stripe amount mismatch for order ${orderId}`);
        return res.status(400).json({ received: true, error: 'Amount mismatch' });
      }

      const updatedOrder = await Order.findOneAndUpdate(
        { _id: orderId, paymentStatus: { $ne: 'Paid' }, status: { $ne: 'Cancelled' } },
        { $set: { paymentStatus: 'Paid', status: 'Processing' }, $addToSet: { stripeEventIds: event.id } },
        { new: true }
      ).populate('userId', 'name email');

      if (updatedOrder) {
        const inventoryLock = await Order.findOneAndUpdate(
          { _id: orderId, inventoryUpdated: false },
          { $set: { inventoryUpdated: true } }
        );
        if (inventoryLock) {
          try {
            await decrementStockAtomic(updatedOrder.products);
          } catch (stockErr) {
            console.error(`Stock decrement failed after payment for order ${orderId}:`, stockErr.message);
          }
        }
        await sendOrderConfirmation(updatedOrder.userId, updatedOrder);
      }
    }

    return res.status(200).json({ received: true });
  } catch (err) {
    console.error('Stripe webhook processing error:', err.message);
    return res.status(500).json({ received: false, message: 'Webhook processing failed' });
  }
};

// Create COD order only (Stripe must use /checkout-session)
exports.createOrder = async (req, res) => {
  try {
    await connectDB();
    const {
      products,
      shippingAddress,
      paymentMethod = 'COD',
      couponCode,
      fulfillmentType = 'delivery',
      deliverySlot = '',
      orderNotes = '',
    } = req.body || {};

    if (paymentMethod !== 'COD') {
      return res.status(400).json({
        success: false,
        message: 'Online card payments must be completed through Stripe checkout session.'
      });
    }

    const safeFulfillment = fulfillmentType === 'pickup' ? 'pickup' : 'delivery';
    const validAddress = validateShippingAddress(shippingAddress, safeFulfillment);
    const { orderProducts, subtotal } = await normalizeOrderProducts(products);
    const { shippingFee, freeShippingThreshold } = await getShippingConfig();
    const safeShippingFee =
      safeFulfillment === 'pickup' || (freeShippingThreshold > 0 && subtotal >= freeShippingThreshold)
        ? 0
        : shippingFee;

    const { code: appliedCoupon, discountAmount, couponId } = await resolveCouponDiscount(couponCode, subtotal);
    const computedFinalPrice = Number(Math.max(0, subtotal + safeShippingFee - discountAmount).toFixed(2));

    // Decrement stock atomically BEFORE creating order
    await decrementStockAtomic(orderProducts);

    let createdOrder;
    try {
      createdOrder = await Order.create({
        userId: req.user.id,
        products: orderProducts,
        shippingAddress: validAddress,
        paymentMethod: 'COD',
        totalPrice: subtotal,
        shippingFee: safeShippingFee,
        discount: discountAmount,
        couponCode: appliedCoupon,
        fulfillmentType: safeFulfillment,
        deliverySlot: typeof deliverySlot === 'string' ? deliverySlot.trim().slice(0, 80) : '',
        orderNotes: typeof orderNotes === 'string' ? orderNotes.trim().slice(0, 500) : '',
        finalPrice: computedFinalPrice,
        trackingId: buildOrderTrackingId(),
        inventoryUpdated: true,
      });
    } catch (createErr) {
      await restoreStockAtomic(orderProducts);
      throw createErr;
    }

    if (couponId) {
      await Coupon.findByIdAndUpdate(couponId, { $inc: { usedCount: 1 } });
    }

    await sendOrderConfirmation(req.user, createdOrder);

    res.status(201).json({
      success: true,
      data: createdOrder,
      warnings: [],
    });
  } catch (err) {
    console.error('Order Creation Error:', err.message);
    res.status(400).json({
      success: false,
      message: err.message,
      unavailableItems: err.unavailableItems || [],
    });
  }
};

// Create Stripe checkout session
exports.createCheckoutSession = async (req, res) => {
  try {
    await connectDB();
    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(500).json({ success: false, message: 'Stripe is not configured on server' });
    }

    const {
      products,
      shippingAddress,
      paymentMethod,
      couponCode,
      fulfillmentType = 'delivery',
      deliverySlot = '',
      orderNotes = '',
    } = req.body || {};

    if (paymentMethod !== 'Stripe') {
      return res.status(400).json({ success: false, message: 'Invalid payment method for Stripe checkout' });
    }

    const safeFulfillment = fulfillmentType === 'pickup' ? 'pickup' : 'delivery';
    const validAddress = validateShippingAddress(shippingAddress, safeFulfillment);
    const { orderProducts, subtotal } = await normalizeOrderProducts(products);
    const { shippingFee, freeShippingThreshold } = await getShippingConfig();
    const safeShippingFee =
      safeFulfillment === 'pickup' || (freeShippingThreshold > 0 && subtotal >= freeShippingThreshold)
        ? 0
        : shippingFee;

    const { code: appliedCoupon, discountAmount } = await resolveCouponDiscount(couponCode, subtotal);
    const computedFinalPrice = Number((subtotal + safeShippingFee - discountAmount).toFixed(2));

    if (computedFinalPrice <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid final payment amount' });
    }

    const order = await Order.create({
      userId: req.user.id,
      products: orderProducts,
      shippingAddress: validAddress,
      paymentMethod: 'Stripe',
      totalPrice: subtotal,
      shippingFee: safeShippingFee,
      discount: discountAmount,
      couponCode: appliedCoupon,
      fulfillmentType: safeFulfillment,
      deliverySlot: typeof deliverySlot === 'string' ? deliverySlot.trim().slice(0, 80) : '',
      orderNotes: typeof orderNotes === 'string' ? orderNotes.trim().slice(0, 500) : '',
      finalPrice: computedFinalPrice,
      trackingId: buildOrderTrackingId(),
      paymentStatus: 'Pending',
      inventoryUpdated: false,
    });

    const frontendBaseUrl = (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');

    let session;
    try {
      session = await stripe.checkout.sessions.create({
        mode: 'payment',
        payment_method_types: ['card'],
        customer_email: req.user.email,
        line_items: buildStripeLineItems({
          orderProducts,
          chargeAmount: computedFinalPrice,
          shippingFee: safeShippingFee,
          discountAmount,
        }),
        metadata: {
          orderId: String(order._id),
          userId: String(req.user.id),
        },
        success_url: `${frontendBaseUrl}/checkout/success?orderId=${order._id}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${frontendBaseUrl}/checkout?canceled=true&orderId=${order._id}`,
      });
    } catch (stripeErr) {
      // Avoid orphaned Pending orders if Stripe session creation fails
      await Order.findByIdAndDelete(order._id);
      throw stripeErr;
    }

    order.stripeSessionId = session.id;
    await order.save();

    res.status(200).json({
      success: true,
      sessionId: session.id,
      sessionUrl: session.url,
      orderId: order._id,
      warnings: [],
    });
  } catch (err) {
    res.status(400).json({
      success: false,
      message: err.message,
      unavailableItems: err.unavailableItems || [],
    });
  }
};

// Get order by ID
exports.getOrderById = async (req, res) => {
  try {
    await connectDB();
    if (!isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid order ID' });
    }
    const order = await Order.findById(req.params.id).populate('userId', 'name email');

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const isOwner = order.userId?._id?.toString() === req.user.id;
    const isStaff = req.user.role === 'admin' || req.user.role === 'manager';
    if (!isOwner && !isStaff) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    res.status(200).json({ success: true, data: order });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch order' });
  }
};

// Get logged in user orders (populated with userId name/email for invoice PDF)
exports.getMyOrders = async (req, res) => {
  try {
    await connectDB();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const skip = (page - 1) * limit;

    const total = await Order.countDocuments({ userId: req.user.id });
    const orders = await Order.find({ userId: req.user.id })
      .populate('userId', 'name email')
      .sort('-createdAt')
      .skip(skip)
      .limit(limit);

    res.status(200).json({ success: true, count: orders.length, total, data: orders });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch your orders' });
  }
};

// Get all orders (Admin/Manager)
exports.getOrders = async (req, res) => {
  try {
    await connectDB();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 200));
    const skip = (page - 1) * limit;

    const total = await Order.countDocuments();
    const orders = await Order.find()
      .populate('userId', 'id name email')
      .sort('-createdAt')
      .skip(skip)
      .limit(limit);

    res.status(200).json({ success: true, count: orders.length, total, data: orders });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to fetch orders' });
  }
};

// Update order status (fixed email bug + state machine + stock restoration on cancel)
exports.updateOrderStatus = async (req, res) => {
  try {
    await connectDB();
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const previousStatus = order.status;
    const requestedStatus = req.body?.status;
    const requestedPaymentStatus = req.body?.paymentStatus;

    if (requestedStatus) {
      const allowedNext = ALLOWED_STATUS_TRANSITIONS[previousStatus] || [];
      if (!allowedNext.includes(requestedStatus)) {
        return res.status(400).json({
          success: false,
          message: `Cannot transition order from ${previousStatus} to ${requestedStatus}`
        });
      }
      order.status = requestedStatus;
    }

    if (requestedPaymentStatus) {
      const validPayment = ['Pending', 'Paid', 'Failed', 'Refunded'];
      if (!validPayment.includes(requestedPaymentStatus)) {
        return res.status(400).json({ success: false, message: 'Invalid payment status' });
      }
      order.paymentStatus = requestedPaymentStatus;
    }

    // Restore stock when transitioning into Cancelled
    if (requestedStatus === 'Cancelled' && previousStatus !== 'Cancelled' && order.inventoryUpdated) {
      await restoreStockAtomic(order.products);
      order.inventoryUpdated = false;
    }

    const updatedOrder = await order.save();

    // Send status update email ONLY when status actually changed
    if (requestedStatus && requestedStatus !== previousStatus) {
      const user = await User.findById(order.userId);
      if (user?.email) {
        await sendEmail({
          email: user.email,
          subject: `Order Update: ${updatedOrder.status} - Bakery & Co.`,
          html: orderStatusUpdateTemplate(user, updatedOrder)
        }).catch((err) => console.error('Status update email failed:', err.message));
      }
    }

    res.status(200).json({ success: true, data: updatedOrder });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Mark Stripe order as paid
exports.markOrderPaid = async (req, res) => {
  try {
    await connectDB();
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const isOwner = order.userId.toString() === req.user.id;
    const isStaff = req.user.role === 'admin' || req.user.role === 'manager';
    if (!isOwner && !isStaff) {
      return res.status(403).json({ success: false, message: 'Not authorized' });
    }

    if (order.paymentMethod !== 'Stripe') {
      return res.status(400).json({ success: false, message: 'Order is not a Stripe order' });
    }
    if (order.status === 'Cancelled') {
      return res.status(400).json({ success: false, message: 'Cancelled orders cannot be marked as paid' });
    }
    if (order.paymentStatus === 'Paid') {
      return res.status(200).json({ success: true, data: order });
    }

    const providedSessionId = String(req.body?.sessionId || req.query?.session_id || req.query?.sessionId || '').trim();
    if (!providedSessionId || !order.stripeSessionId || providedSessionId !== order.stripeSessionId) {
      return res.status(400).json({ success: false, message: 'Invalid Stripe session for this order' });
    }

    const stripe = getStripeClient();
    if (!stripe) {
      return res.status(500).json({ success: false, message: 'Stripe is not configured on server' });
    }

    const session = await stripe.checkout.sessions.retrieve(order.stripeSessionId);
    if (session.payment_status !== 'paid') {
      return res.status(400).json({ success: false, message: 'Stripe payment is not completed yet' });
    }
    if (String(session.currency || '').toLowerCase() !== 'bdt') {
      return res.status(400).json({ success: false, message: 'Stripe currency mismatch' });
    }
    if (session.metadata?.orderId !== String(order._id)) {
      return res.status(400).json({ success: false, message: 'Stripe session does not match this order' });
    }

    const expectedAmount = Math.round(toSafeNumber(order.finalPrice, 0) * 100);
    if (session.amount_total !== expectedAmount) {
      return res.status(400).json({ success: false, message: 'Stripe payment amount mismatch' });
    }

    const updatedOrder = await Order.findOneAndUpdate(
      { _id: order._id, paymentStatus: { $ne: 'Paid' }, status: { $ne: 'Cancelled' } },
      { $set: { paymentStatus: 'Paid', status: 'Processing' } },
      { new: true }
    ).populate('userId', 'name email');

    if (updatedOrder) {
      const inventoryLock = await Order.findOneAndUpdate(
        { _id: order._id, inventoryUpdated: false },
        { $set: { inventoryUpdated: true } }
      );
      if (inventoryLock) {
        await decrementStockAtomic(updatedOrder.products);
      }
      await sendOrderConfirmation(updatedOrder.userId, updatedOrder);
      return res.status(200).json({ success: true, data: updatedOrder });
    }

    const alreadyPaidOrder = await Order.findById(order._id).populate('userId', 'name email');
    return res.status(200).json({ success: true, data: alreadyPaidOrder });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Cancel an order (12-hour window enforced server-side)
exports.cancelMyOrder = async (req, res) => {
  try {
    await connectDB();
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    if (order.userId.toString() !== req.user.id) {
      return res.status(403).json({ success: false, message: 'Not authorized to cancel this order' });
    }
    if (order.status !== 'Pending' && order.status !== 'Processing') {
      return res.status(400).json({ success: false, message: 'Order cannot be cancelled at this stage' });
    }

    const hoursSinceOrder = (Date.now() - new Date(order.createdAt).getTime()) / (1000 * 60 * 60);
    if (hoursSinceOrder > 12) {
      return res.status(400).json({ success: false, message: 'Orders can only be cancelled within 12 hours of placement.' });
    }

    if (order.inventoryUpdated) {
      await restoreStockAtomic(order.products);
      order.inventoryUpdated = false;
    }

    order.status = 'Cancelled';
    await order.save();

    res.status(200).json({ success: true, data: order });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
};

// Delete order (Admin/Manager — restores stock if still reserved)
exports.deleteOrder = async (req, res) => {
  try {
    await connectDB();
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (order.status !== 'Delivered' && order.inventoryUpdated) {
      await restoreStockAtomic(order.products);
    }

    await order.deleteOne();
    res.status(200).json({ success: true, data: {} });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to delete order' });
  }
};

// Get dashboard stats via MongoDB aggregation (excludes cancelled & unpaid Stripe)
exports.getDashboardStats = async (req, res) => {
  try {
    await connectDB();
    const matchValidOrders = {
      status: { $ne: 'Cancelled' },
      $or: [
        { paymentMethod: 'COD' },
        { paymentStatus: 'Paid' },
      ],
    };

    const [statsAgg, totalUsers, lowStockCount] = await Promise.all([
      Order.aggregate([
        { $match: matchValidOrders },
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: '$finalPrice' },
            totalOrders: { $sum: 1 },
          },
        },
      ]),
      User.countDocuments(),
      Product.countDocuments({ stock: { $lte: 5 } }),
    ]);

    const totalRevenue = statsAgg[0]?.totalRevenue || 0;
    const totalOrders = statsAgg[0]?.totalOrders || 0;
    const avgOrderValue = totalOrders > 0 ? Number((totalRevenue / totalOrders).toFixed(2)) : 0;

    res.status(200).json({
      success: true,
      data: {
        totalRevenue: Math.round(totalRevenue),
        totalOrders,
        totalUsers,
        avgOrderValue,
        lowStockCount,
      },
    });
  } catch (err) {
    res.status(400).json({ success: false, message: 'Failed to load dashboard stats' });
  }
};

// Real analytics time-series & category breakdown for /management
exports.getAnalytics = async (req, res) => {
  try {
    await connectDB();
    const days = Math.min(90, Math.max(7, parseInt(req.query.days, 10) || 7));
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - (days - 1));
    startDate.setHours(0, 0, 0, 0);

    const prevStartDate = new Date(startDate);
    prevStartDate.setDate(prevStartDate.getDate() - days);

    const validPaymentFilter = {
      status: { $ne: 'Cancelled' },
      $or: [{ paymentMethod: 'COD' }, { paymentStatus: 'Paid' }],
    };

    const [dailySales, prevRevenueAgg, categoryBreakdown, lowStockProducts] = await Promise.all([
      Order.aggregate([
        { $match: { ...validPaymentFilter, createdAt: { $gte: startDate } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            sales: { $sum: '$finalPrice' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Order.aggregate([
        { $match: { ...validPaymentFilter, createdAt: { $gte: prevStartDate, $lt: startDate } } },
        { $group: { _id: null, total: { $sum: '$finalPrice' } } },
      ]),
      Order.aggregate([
        { $match: validPaymentFilter },
        { $unwind: '$products' },
        {
          $lookup: {
            from: 'products',
            localField: 'products.productId',
            foreignField: '_id',
            as: 'productDoc',
          },
        },
        { $unwind: { path: '$productDoc', preserveNullAndEmptyArrays: true } },
        {
          $group: {
            _id: { $ifNull: ['$productDoc.category', 'Other'] },
            revenue: { $sum: { $multiply: ['$products.price', '$products.quantity'] } },
            quantity: { $sum: '$products.quantity' },
          },
        },
        { $sort: { revenue: -1 } },
        { $limit: 6 },
      ]),
      Product.find({ stock: { $lte: 5 } })
        .select('name category stock price images')
        .sort('stock')
        .limit(8),
    ]);

    const salesMap = new Map(dailySales.map((d) => [d._id, d]));
    const salesSeries = [];
    let currentPeriodTotal = 0;

    for (let i = 0; i < days; i += 1) {
      const dateObj = new Date(startDate);
      dateObj.setDate(startDate.getDate() + i);
      const isoKey = dateObj.toISOString().slice(0, 10);
      const label = days <= 14
        ? dateObj.toLocaleDateString('en-US', { weekday: 'short' })
        : dateObj.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const entry = salesMap.get(isoKey);
      const sales = Math.round(entry?.sales || 0);
      currentPeriodTotal += sales;
      salesSeries.push({ date: isoKey, name: label, sales, orders: entry?.orders || 0 });
    }

    const prevPeriodTotal = prevRevenueAgg[0]?.total || 0;
    const growthPercent = prevPeriodTotal > 0
      ? Math.round(((currentPeriodTotal - prevPeriodTotal) / prevPeriodTotal) * 100)
      : currentPeriodTotal > 0 ? 100 : 0;

    res.status(200).json({
      success: true,
      data: {
        days,
        growthPercent,
        currentPeriodTotal,
        salesSeries,
        categoryData: categoryBreakdown.map((c) => ({
          name: c._id,
          value: Math.round(c.revenue),
          quantity: c.quantity,
        })),
        lowStockProducts,
      },
    });
  } catch (err) {
    console.error('Analytics error:', err.message);
    res.status(400).json({ success: false, message: 'Failed to load analytics' });
  }
};
