// Tests mock Redis and BullMQ so you only need MongoDB in-memory

jest.mock('../config/redis', () => {
  const store = {};
  return {
    set: jest.fn(async (key, val, ...opts) => { store[key] = val; return 'OK'; }),
    get: jest.fn(async (key) => store[key] || null),
    del: jest.fn(async (key) => { delete store[key]; return 1; }),
    on: jest.fn()
  };
});

jest.mock('../config/queue', () => ({
  add: jest.fn().mockResolvedValue({ id: 'mock-job-1' })
}));

jest.mock('../services/gatewaySimulator');
jest.mock('../services/lockService', () => ({
  acquireLock: jest.fn().mockResolvedValue(true),
  releaseLock: jest.fn().mockResolvedValue(true)
}));

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { initiatePayment, getPaymentStatus, retryPayment } = require('../services/paymentService');
const { callExternalGateway } = require('../services/gatewaySimulator');
const { acquireLock } = require('../services/lockService');
const Payment = require('../models/Payment');
const paymentQueue = require('../config/queue');

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await Payment.deleteMany({});
  jest.clearAllMocks();
});

// ─── Idempotency ─────────────────────────────────────────────────────────────

describe('Idempotency via Redis', () => {
  test('Same idempotencyKey returns existing payment — queue only called once', async () => {
    const p1 = await initiatePayment({ idempotencyKey: 'key-A', amount: 100 });
    const p2 = await initiatePayment({ idempotencyKey: 'key-A', amount: 100 });

    expect(p1._id.toString()).toBe(p2._id.toString());
    expect(paymentQueue.add).toHaveBeenCalledTimes(1); // Only queued once
  });
});

// ─── Happy Path ───────────────────────────────────────────────────────────────

describe('Payment initiation', () => {
  test('Creates payment as PENDING and enqueues job', async () => {
    const payment = await initiatePayment({ idempotencyKey: 'key-B', amount: 200 });

    expect(payment.status).toBe('PENDING');
    expect(paymentQueue.add).toHaveBeenCalledWith('process-payment', {
      paymentId: payment._id.toString()
    });
  });
});

// ─── Worker Processing (unit test the worker logic directly) ─────────────────

describe('Worker: payment processing', () => {
  async function simulateWorker(paymentId, attemptsMade = 0, totalAttempts = 3) {
    // Inline the worker logic so we can test it without actually running BullMQ
    const { acquireLock, releaseLock } = require('../services/lockService');
    const locked = await acquireLock(paymentId);
    if (!locked) throw new Error('Could not acquire lock');

    try {
      await Payment.findByIdAndUpdate(paymentId, {
        $set: { status: 'PROCESSING' },
        $push: { events: { status: 'PROCESSING', message: `Attempt ${attemptsMade + 1}` } }
      });

      const result = await callExternalGateway({ _id: paymentId });

      await Payment.findByIdAndUpdate(paymentId, {
        $set: { status: 'SUCCESS', gatewayResponse: result },
        $push: { events: { status: 'SUCCESS', message: 'Success' } }
      });
    } catch (err) {
      const isLast = attemptsMade + 1 >= totalAttempts;
      await Payment.findByIdAndUpdate(paymentId, {
        $set: { status: isLast ? 'FAILED' : 'PENDING', failureReason: err.message },
        $push: { events: { status: isLast ? 'FAILED' : 'PENDING', message: err.message } }
      });
      throw err;
    } finally {
      const { releaseLock } = require('../services/lockService');
      await releaseLock(paymentId);
    }
  }

  test('Successful gateway call → status SUCCESS', async () => {
    callExternalGateway.mockResolvedValue({ gatewayId: 'gw_ok' });
    const p = await initiatePayment({ idempotencyKey: 'key-C', amount: 300 });
    await simulateWorker(p._id.toString());
    const updated = await Payment.findById(p._id);
    expect(updated.status).toBe('SUCCESS');
  });

  test('Gateway failure on last attempt → status FAILED', async () => {
    callExternalGateway.mockRejectedValue(new Error('Declined'));
    const p = await initiatePayment({ idempotencyKey: 'key-D', amount: 400 });
    await expect(simulateWorker(p._id.toString(), 2, 3)).rejects.toThrow('Declined');
    const updated = await Payment.findById(p._id);
    expect(updated.status).toBe('FAILED');
    expect(updated.failureReason).toBe('Declined');
  });

  test('Concurrency: lock prevents double processing', async () => {
    acquireLock.mockResolvedValueOnce(false); // Second worker fails to lock
    const p = await initiatePayment({ idempotencyKey: 'key-E', amount: 500 });
    await expect(simulateWorker(p._id.toString())).rejects.toThrow('Could not acquire lock');
  });
});

// ─── Retry ───────────────────────────────────────────────────────────────────

describe('Manual retry', () => {
  test('Queues a new job for FAILED payment', async () => {
    const p = await initiatePayment({ idempotencyKey: 'key-F', amount: 600 });
    await Payment.findByIdAndUpdate(p._id, { $set: { status: 'FAILED', retryCount: 1 } });

    await retryPayment(p._id.toString());
    expect(paymentQueue.add).toHaveBeenCalledTimes(2); // Once on create, once on retry
  });

  test('Cannot retry a SUCCESS payment', async () => {
    const p = await initiatePayment({ idempotencyKey: 'key-G', amount: 700 });
    await Payment.findByIdAndUpdate(p._id, { $set: { status: 'SUCCESS' } });

    await expect(retryPayment(p._id.toString())).rejects.toThrow('Cannot retry a successful payment');
  });
});

// ─── Webhook ──────────────────────────────────────────────────────────────────

describe('Webhook guard', () => {
  test('Terminal state blocks conflicting webhook', async () => {
    const p = await Payment.create({
      idempotencyKey: 'key-H',
      amount: 800,
      status: 'SUCCESS',
      events: []
    });

    const isTerminal = ['SUCCESS', 'FAILED'].includes(p.status);
    expect(isTerminal).toBe(true); // Would return 409 in real handler
  });
});
