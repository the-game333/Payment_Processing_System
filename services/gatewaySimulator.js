const logger = require('../utils/logger');

// Simulates an external payment gateway with random outcomes
async function callExternalGateway(payment) {
  const roll = Math.random();

  // 20% chance of timeout
  if (roll < 0.2) {
    const delay = 5000 + Math.random() * 5000; // 5-10s delay
    logger.warn(`[Gateway] Timeout simulated for payment ${payment._id}`);
    await sleep(delay);
    throw new Error('Gateway timeout');
  }

  // 20% chance of failure
  if (roll < 0.4) {
    await sleep(500);
    logger.warn(`[Gateway] Failure simulated for payment ${payment._id}`);
    throw new Error('Gateway declined the payment');
  }

  // 60% success with a short delay
  const delay = 500 + Math.random() * 1500;
  await sleep(delay);
  logger.info(`[Gateway] Success for payment ${payment._id}`);

  return {
    gatewayId: `gw_${Date.now()}`,
    status: 'approved',
    timestamp: new Date()
  };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = { callExternalGateway };
