const express = require('express');
const router = express.Router();
const Payment = require('../models/Payment');
const logger = require('../utils/logger');

// POST /api/webhook/payment — Simulate external gateway calling back
router.post('/payment', async (req, res) => {
  try {
    const { paymentId, status, gatewayId, reason } = req.body;

    if (!paymentId || !status) {
      return res.status(400).json({ error: 'paymentId and status required' });
    }

    const payment = await Payment.findById(paymentId);
    if (!payment) return res.status(404).json({ error: 'Payment not found' });

    // Ignore duplicate callbacks that don't change anything
    if (payment.status === status) {
      logger.info(`[Webhook] Duplicate callback ignored for payment ${paymentId}, already ${status}`);
      return res.json({ message: 'Duplicate webhook ignored', payment });
    }

    // Ignore callbacks that conflict (e.g., trying to FAIL a SUCCESS)
    const terminalStates = ['SUCCESS', 'FAILED'];
    if (terminalStates.includes(payment.status)) {
      logger.warn(`[Webhook] Conflicting callback ignored. Payment ${paymentId} is already ${payment.status}`);
      return res.status(409).json({ error: `Payment already in terminal state: ${payment.status}` });
    }

    // Apply the update
    const validStatuses = ['PENDING', 'PROCESSING', 'SUCCESS', 'FAILED'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: `Invalid status: ${status}` });
    }

    const updated = await Payment.findByIdAndUpdate(paymentId, {
      $set: {
        status,
        gatewayResponse: { gatewayId, receivedAt: new Date() },
        failureReason: reason || null
      },
      $push: {
        events: {
          status,
          message: `Webhook update: ${reason || status}`
        }
      }
    }, { new: true });

    logger.info(`[Webhook] Payment ${paymentId} updated to ${status} via webhook`);
    res.json({ message: 'Webhook processed', payment: updated });

  } catch (err) {
    logger.error(`[Webhook] Error: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
