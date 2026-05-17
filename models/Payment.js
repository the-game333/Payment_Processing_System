const mongoose = require('mongoose');

const paymentSchema = new mongoose.Schema({
  idempotencyKey: { type: String, unique: true, required: true }, // Prevents duplicate payments
  amount: { type: Number, required: true },
  currency: { type: String, default: 'USD' },
  status: {
    type: String,
    enum: ['PENDING', 'PROCESSING', 'SUCCESS', 'FAILED'],
    default: 'PENDING'
  },
  retryCount: { type: Number, default: 0 },
  maxRetries: { type: Number, default: 3 },
  gatewayResponse: { type: Object, default: null },
  failureReason: { type: String, default: null },
  lockedAt: { type: Date, default: null }, // For concurrency control
  events: [{ // Audit log of all state changes
    status: String,
    message: String,
    timestamp: { type: Date, default: Date.now }
  }]
}, { timestamps: true });

module.exports = mongoose.model('Payment', paymentSchema);
