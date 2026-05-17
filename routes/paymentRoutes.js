const express = require('express');
const router = express.Router();
const { initiatePayment, getPaymentStatus, retryPayment } = require('../services/paymentService');
const logger = require('../utils/logger');

// POST /api/payments — Initiate a payment
router.post('/', async (req, res) => {
  try {
    const { idempotencyKey, amount, currency } = req.body;

    if (!idempotencyKey || !amount) {
      return res.status(400).json({ error: 'idempotencyKey and amount are required' });
    }
    if (typeof amount !== 'number' || amount <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number' });
    }

    const payment = await initiatePayment({ idempotencyKey, amount, currency });
    // Return 201 immediately — worker processes it in background
    res.status(201).json({
      message: 'Payment accepted and queued for processing',
      payment
    });
  } catch (err) {
    logger.error(`[Route] POST /payments: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// GET /api/payments/:id — Poll payment status
router.get('/:id', async (req, res) => {
  try {
    const payment = await getPaymentStatus(req.params.id);
    if (!payment) return res.status(404).json({ error: 'Payment not found' });
    res.json(payment);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/payments/:id/retry — Manual retry
router.post('/:id/retry', async (req, res) => {
  try {
    await retryPayment(req.params.id);
    res.json({ message: 'Retry job queued' });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

module.exports = router;
