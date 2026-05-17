const redis = require('../config/redis');

const IDEMPOTENCY_TTL = 60 * 60 * 24; // 24 hours

// Store a payment ID against an idempotency key in Redis
async function setIdempotencyKey(key, paymentId) {
  await redis.set(`idempotency:${key}`, paymentId.toString(), 'EX', IDEMPOTENCY_TTL);
}

// Check if we've seen this key before — returns paymentId string or null
async function getIdempotencyKey(key) {
  return redis.get(`idempotency:${key}`);
}

module.exports = { setIdempotencyKey, getIdempotencyKey };
