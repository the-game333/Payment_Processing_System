const redis = require('../config/redis');

const LOCK_TTL = 30; // seconds — auto-expires if worker crashes

// Try to acquire a lock for a payment
// Returns true if lock acquired, false if already locked
async function acquireLock(paymentId) {
  // SET key value NX EX ttl — only sets if key doesn't exist (atomic)
  const result = await redis.set(
    `lock:payment:${paymentId}`,
    '1',
    'NX',   // Only set if Not eXists
    'EX',   // Expiry
    LOCK_TTL
  );
  return result === 'OK'; // 'OK' means we got the lock
}

// Release the lock after processing
async function releaseLock(paymentId) {
  await redis.del(`lock:payment:${paymentId}`);
}

module.exports = { acquireLock, releaseLock };
