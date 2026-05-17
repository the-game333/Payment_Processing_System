const Payment = require('../models/Payment');
const paymentQueue = require('../config/queue');
const { setIdempotencyKey, getIdempotencyKey } = require('./idempotencyService');
const logger = require('../utils/logger');

// ─── Initiate Payment ────────────────────────────────────────────────────────
// Called by the API. Checks Redis for duplicate, saves to MongoDB, enqueues job.

async function initiatePayment({ idempotencyKey, amount, currency = 'USD' }) {
  // 1. Check Redis idempotency store first (fast, no DB hit)
  const existingId = await getIdempotencyKey(idempotencyKey);
  if (existingId) {
    logger.info(`[Idempotency] Key "${idempotencyKey}" already used → returning payment ${existingId}`);
    return Payment.findById(existingId);
  }

  // 2. Create payment record in MongoDB with PENDING status
  const payment = await Payment.create({
    idempotencyKey,
    amount,
    currency,
    status: 'PENDING',
    events: [{ status: 'PENDING', message: 'Payment initiated' }]
  });

  // 3. Store in Redis so future duplicate requests are caught fast
  await setIdempotencyKey(idempotencyKey, payment._id);

  // 4. Push job to BullMQ queue — worker.js will pick it up
  await paymentQueue.add('process-payment', { paymentId: payment._id.toString() });

  logger.info(`[Payment] Created ${payment._id} and enqueued job`);
  return payment;
}

// ─── Get Status ──────────────────────────────────────────────────────────────

async function getPaymentStatus(paymentId) {
  return Payment.findById(paymentId);
}

// ─── Manual Retry ────────────────────────────────────────────────────────────

async function retryPayment(paymentId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw new Error('Payment not found');
  if (payment.status === 'SUCCESS') throw new Error('Cannot retry a successful payment');
  if (payment.retryCount >= payment.maxRetries) throw new Error('Max retries exceeded');

  // Reset to PENDING and push a new job
  await Payment.findByIdAndUpdate(paymentId, {
    $set: { status: 'PENDING' },
    $push: { events: { status: 'PENDING', message: 'Manual retry triggered' } }
  });

  await paymentQueue.add('process-payment', { paymentId: paymentId.toString() });
  logger.info(`[Payment] Manual retry enqueued for ${paymentId}`);
}

module.exports = { initiatePayment, getPaymentStatus, retryPayment };
