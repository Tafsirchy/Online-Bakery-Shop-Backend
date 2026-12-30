const mongoose = require('mongoose');
const dns = require('dns');

// On local dev environments with flaky ISP SRV resolution, fall back to public DNS
const shouldTryPublicDnsFallback = () =>
  process.env.FORCE_PUBLIC_DNS === 'true' ||
  (process.env.VERCEL !== '1' && process.env.NODE_ENV !== 'production' && process.env.FORCE_PUBLIC_DNS !== 'false');

if (process.env.FORCE_PUBLIC_DNS === 'true') {
  dns.setServers(['8.8.8.8', '8.8.4.4']);
}

let cachedConnection = null;

let connectingPromise = null;

const connectDB = async () => {
  if (cachedConnection && mongoose.connection.readyState === 1) {
    return cachedConnection;
  }

  if (connectingPromise) {
    return connectingPromise;
  }

  if (!process.env.MONGO_URI) {
    throw new Error('MONGO_URI is missing');
  }

  const attemptConnect = () =>
    mongoose.connect(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 10000,
      socketTimeoutMS: 45000,
      maxPoolSize: 10,
      family: 4,
    });

  connectingPromise = attemptConnect()
    .catch(async (firstError) => {
      if (
        shouldTryPublicDnsFallback() &&
        (firstError.message.includes('ECONNREFUSED') || firstError.message.includes('querySrv'))
      ) {
        dns.setServers(['8.8.8.8', '8.8.4.4']);
        return attemptConnect();
      }
      throw firstError;
    })
    .then((conn) => {
      cachedConnection = conn;
      connectingPromise = null;
      console.log(`MongoDB Connected: ${conn.connection.host}`);
      return conn;
    })
    .catch((error) => {
      connectingPromise = null;
      if (error.message.includes('ECONNREFUSED')) {
        console.error('❌ MongoDB Connection Error: Could not reach the database server.');
        console.error('💡 TIP: Check if your current IP is whitelisted in MongoDB Atlas or if a VPN/Firewall is blocking the connection.');
      } else {
        console.error('❌ MongoDB Connection Error:', error.message);
      }
      throw error;
    });

  return connectingPromise;
};

module.exports = connectDB;
