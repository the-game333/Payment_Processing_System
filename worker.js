// worker.js — Run this as a SEPARATE process: node worker.js
// It continuously listens to the BullMQ queue and processes payment jobs.

const { Worker } = require('bullmq');
const mongoose = require('mongoose');
const redis = require('./config/redis');
const Payment = require('./models/Payment');
const { callExternalGateway } = require('./services/gatewaySimulator');
const { acquireLock, releaseLock } = require('./services/lockService');
const logger = require('./utils/logger');

// Connect worker to MongoDB
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/payments')
  .then(() => logger.info('[Worker] MongoDB connected'))
  .catch(err => logger.error('[Worker] MongoDB error:', err));

// ─── Job Processor ────────────────────────────────────────────────────────────

async function processPaymentJob(job) {
  const { paymentId } = job.data;
  logger.info(`[Worker] Processing job ${job.id} for payment ${paymentId}, attempt ${job.attemptsMade + 1}`);

  // 1. Distributed lock via Redis — prevents two workers running same payment
  const locked = await acquireLock(paymentId);
  if (!locked) {
    logger.warn(`[Worker] Could not acquire lock for ${paymentId} — another worker is processing it`);
    throw new Error('Payment is already being processed'); // BullMQ will retry
  }

  try {
    // 2. Mark as PROCESSING in MongoDB
    const payment = await Payment.findByIdAndUpdate(paymentId, {
      $set: { status: 'PROCESSING' },
      $push: { events: { status: 'PROCESSING', message: `Processing attempt ${job.attemptsMade + 1}` } }
    }, { new: true });

    if (!payment) throw new Error(`Payment ${paymentId} not found`);

    // 3. Call external gateway (may throw timeout/failure)
    const gatewayResult = await Promise.race([
      callExternalGateway(payment),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Local timeout after 8s')), 8000)
      )
    ]);

    // 4. SUCCESS — update MongoDB
    await Payment.findByIdAndUpdate(paymentId, {
      $set: {
        status: 'SUCCESS',
        gatewayResponse: gatewayResult,
        failureReason: null
      },
      $push: { events: { status: 'SUCCESS', message: 'Payment approved by gateway' } }
    });

    logger.info(`[Worker] Payment ${paymentId} SUCCESS`);

  } catch (err) {
    // 5. FAILURE — increment retry count, update status
    const payment = await Payment.findById(paymentId);
    const newRetryCount = (payment?.retryCount || 0) + 1;
    const isLastAttempt = job.attemptsMade + 1 >= job.opts.attempts;

    await Payment.findByIdAndUpdate(paymentId, {
      $set: {
        status: isLastAttempt ? 'FAILED' : 'PENDING',
        retryCount: newRetryCount,
        failureReason: err.message
      },
      $push: {
        events: {
          status: isLastAttempt ? 'FAILED' : 'PENDING',
          message: `Attempt ${job.attemptsMade + 1} failed: ${err.message}`
        }
      }
    });

    logger.warn(`[Worker] Payment ${paymentId} failed: ${err.message}. isLastAttempt=${isLastAttempt}`);

    // Re-throw so BullMQ knows the job failed and can retry with backoff
    throw err;

  } finally {
    // Always release the lock
    await releaseLock(paymentId);
  }
}

// ─── Start Worker ─────────────────────────────────────────────────────────────

const worker = new Worker('payments', processPaymentJob, {
  connection: redis,
  concurrency: 5 // Process up to 5 payments in parallel
});

worker.on('completed', (job) => {
  logger.info(`[Worker] Job ${job.id} completed`);
});

worker.on('failed', (job, err) => {
  logger.error(`[Worker] Job ${job.id} failed: ${err.message}`);
});

worker.on('error', (err) => {
  logger.error('[Worker] Worker error:', err.message);
});

logger.info('[Worker] Payment worker started, waiting for jobs...');
