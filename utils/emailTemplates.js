const { escapeHtml } = require('../middleware/security.middleware');

const brandColor = '#4a3728';
const brandColorLight = '#f7f1e3';
const brandAccent = '#556332';

const baseWrapper = (bodyHtml) => {
  const year = new Date().getFullYear();
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bakery &amp; Co.</title>
</head>
<body style="font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;line-height:1.6;color:#4a3728;background-color:#fffbf2;margin:0;padding:24px 12px;">
  <div style="max-width:600px;margin:0 auto;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e0d5c1;">
    <div style="background-color:${brandColorLight};padding:28px 24px;text-align:center;border-bottom:3px solid ${brandAccent};">
      <h1 style="margin:0;color:${brandColor};font-family:Georgia,serif;font-size:26px;letter-spacing:1px;">BAKERY &amp; CO.</h1>
    </div>
    <div style="padding:36px 28px;color:#4a3728;">
      ${bodyHtml}
    </div>
    <div style="background-color:${brandColor};color:#fffbf2;text-align:center;padding:20px 24px;font-size:12px;">
      <p style="margin:4px 0;color:#fffbf2;">Bakery &amp; Co. &copy; ${year}</p>
      <p style="margin:4px 0;color:#e0d5c1;">Artisanal Breads &amp; Pastries &bull; Dhaka, Bangladesh</p>
    </div>
  </div>
</body>
</html>`;
};

const getClientUrl = () => (process.env.CLIENT_URL || 'http://localhost:3000').replace(/\/+$/, '');

exports.welcomeEmailTemplate = (name) => {
  const safeName = escapeHtml(name || 'Friend');
  const shopUrl = `${getClientUrl()}/shop`;
  return baseWrapper(`
    <h2 style="color:${brandColor};font-family:Georgia,serif;margin-top:0;">Welcome to Bakery &amp; Co., ${safeName}!</h2>
    <p>We are thrilled to welcome you to our community of bread and pastry lovers.</p>
    <p>Your account is active and ready. Explore today's freshly baked loaves, pastries, and celebration cakes.</p>
    <a href="${escapeHtml(shopUrl)}" style="display:inline-block;padding:12px 24px;background-color:${brandAccent};color:#ffffff;text-decoration:none;font-weight:bold;border-radius:8px;margin-top:16px;">Explore Fresh Bakes</a>
  `);
};

exports.passwordResetTemplate = (resetUrl) => {
  const safeUrl = escapeHtml(resetUrl);
  return baseWrapper(`
    <h2 style="color:${brandColor};font-family:Georgia,serif;margin-top:0;">Password Reset Request</h2>
    <p>We received a request to reset the password for your Bakery &amp; Co. account.</p>
    <p>If you did not request this, you can safely ignore this email. This link expires in 10 minutes.</p>
    <a href="${safeUrl}" style="display:inline-block;padding:12px 24px;background-color:${brandAccent};color:#ffffff;text-decoration:none;font-weight:bold;border-radius:8px;margin-top:16px;">Reset My Password</a>
    <p style="margin-top:24px;font-size:12px;color:#63554a;word-break:break-all;">Or copy and paste this link:<br/>${safeUrl}</p>
  `);
};

exports.orderConfirmationTemplate = (user, order) => {
  const safeName = escapeHtml(user?.name || 'Valued Customer');
  const safeTracking = escapeHtml(order?.trackingId || '');
  const safeMethod = escapeHtml(order?.paymentMethod || '');
  const orderDate = order?.createdAt ? new Date(order.createdAt).toLocaleDateString() : new Date().toLocaleDateString();
  const trackUrl = `${getClientUrl()}/customer?tab=orders`;

  return baseWrapper(`
    <h2 style="color:${brandColor};font-family:Georgia,serif;margin-top:0;">Order Confirmed!</h2>
    <p>Thank you for your order, <strong>${safeName}</strong>!</p>
    <p>Our bakers have received your request and are preparing your fresh batch.</p>
    <div style="background-color:${brandColorLight};padding:18px;border-radius:8px;margin:20px 0;">
      <p style="margin:6px 0;"><strong>Order ID:</strong> #${safeTracking}</p>
      <p style="margin:6px 0;"><strong>Date:</strong> ${escapeHtml(orderDate)}</p>
      <p style="margin:6px 0;"><strong>Payment Method:</strong> ${safeMethod}</p>
      <p style="margin:6px 0;"><strong>Total Amount:</strong> &#2547;${Number(order?.finalPrice || 0).toFixed(2)}</p>
    </div>
    <p>You can track your order anytime from your customer dashboard.</p>
    <a href="${escapeHtml(trackUrl)}" style="display:inline-block;padding:12px 24px;background-color:${brandAccent};color:#ffffff;text-decoration:none;font-weight:bold;border-radius:8px;margin-top:12px;">Track My Order</a>
  `);
};

exports.orderStatusUpdateTemplate = (user, order) => {
  const statusMessages = {
    Pending: 'Your order has been received and is awaiting confirmation.',
    Processing: 'Our bakers have started preparing your order!',
    Shipped: 'Great news! Your order is out for delivery and on its way to you.',
    Delivered: 'Your order has been delivered! Enjoy your freshly baked treats.',
    Cancelled: 'Your order has been cancelled. If you have questions, please contact our team.',
  };

  const safeStatus = escapeHtml(order?.status || 'Updated');
  const statusMessage = statusMessages[order?.status] || 'Your order status has been updated.';
  const safeName = escapeHtml(user?.name || 'Valued Customer');
  const safeTracking = escapeHtml(order?.trackingId || '');
  const trackUrl = `${getClientUrl()}/customer?tab=orders`;

  return baseWrapper(`
    <h2 style="color:${brandColor};font-family:Georgia,serif;margin-top:0;">Order Update</h2>
    <p>Hi <strong>${safeName}</strong>,</p>
    <p>${escapeHtml(statusMessage)}</p>
    <div style="background-color:${brandColorLight};padding:18px;border-radius:8px;margin:20px 0;">
      <p style="margin:6px 0;"><strong>Order ID:</strong> #${safeTracking}</p>
      <p style="margin:6px 0;"><strong>New Status:</strong> <span style="color:${brandAccent};font-weight:bold;">${safeStatus}</span></p>
    </div>
    <a href="${escapeHtml(trackUrl)}" style="display:inline-block;padding:12px 24px;background-color:${brandAccent};color:#ffffff;text-decoration:none;font-weight:bold;border-radius:8px;margin-top:12px;">View Order Details</a>
  `);
};
