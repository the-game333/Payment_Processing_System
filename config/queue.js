const { Queue } = require('bullmq');
const redis = require('./redis');

// The payment queue — jobs are added here by the API,
// picked up by worker.js
const paymentQueue = new Queue('payments', {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,                  // Max retry attempts
    backoff: {
      type: 'exponential',        // Exponential backoff built into BullMQ
      delay: 1000                 // Start at 1s → 2s → 4s
    },
    removeOnComplete: false,      // Keep completed jobs for debugging
    removeOnFail: false
  }
});

module.exports = paymentQueue;
