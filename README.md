# Payment Processing System

A backend system that simulates real-world payment gateway behavior — built with Node.js, Express, MongoDB, Redis, and BullMQ.

---

## Architecture

```
Client
  │
  ▼
Express API
  │
  ├──► MongoDB          → stores payments (source of truth)
  │
  ├──► Redis
  │      ├── Idempotency keys   (key → paymentId, 24h TTL)
  │      └── Distributed locks  (lock:payment:<id>, 30s TTL)
  │
  └──► BullMQ Queue (Redis-backed)
              │
              ▼
        Payment Worker  ← separate process
              │
              ▼
        External Gateway Simulator
        (60% success · 20% failure · 20% timeout)
              │
              ▼
        MongoDB updated with result
```

**The API and Worker are two separate Node processes.** The API accepts requests and enqueues jobs immediately. The Worker does the actual processing in the background. This means the API is always fast and non-blocking.

---

## Features

| Requirement | Implementation |
|---|---|
| **Payment Lifecycle** | `PENDING → PROCESSING → SUCCESS / FAILED` state machine |
| **Idempotency** | Redis `SET NX` — same `idempotencyKey` always returns the same payment |
| **Retry + Backoff** | BullMQ built-in: 3 attempts, exponential backoff (1s → 2s → 4s) |
| **Distributed Lock** | Redis `SET NX EX 30` — prevents two workers processing same payment simultaneously |
| **Concurrency Safe** | Atomic Redis operations mean no race conditions across workers |
| **Gateway Simulation** | Random outcomes: success, decline, delay, timeout — all handled |
| **Webhook Handling** | Terminal state guard blocks conflicting/duplicate callbacks |
| **Audit Trail** | Every state change is appended to `events[]` on the payment document |
| **Observability** | Timestamped logs at every step: initiation, lock, gateway call, retry, result |

---

## Project Structure

```
payment-system/
├── server.js                       # Express app entry point (API)
├── worker.js                       # BullMQ worker entry point (runs separately)
│
├── config/
│   ├── redis.js                    # Redis client (ioredis)
│   └── queue.js                    # BullMQ queue definition
│
├── models/
│   └── Payment.js                  # Mongoose schema (status, retryCount, events, lock)
│
├── routes/
│   ├── paymentRoutes.js            # POST /payments, GET /payments/:id, POST /retry
│   └── webhookRoutes.js            # POST /webhook/payment
│
├── services/
│   ├── paymentService.js           # Initiate, status, manual retry logic
│   ├── idempotencyService.js       # Redis idempotency key read/write
│   ├── lockService.js              # Redis distributed lock acquire/release
│   └── gatewaySimulator.js         # Simulated external gateway (random outcomes)
│
├── utils/
│   └── logger.js                   # Simple timestamped console logger
│
├── tests/
│   └── payment.test.js             # Jest tests (Redis + BullMQ fully mocked)
│
├── .env.example                    # Environment variable template
├── .gitignore
└── package.json
```

---

## Prerequisites

You need three things running before starting:

- **Node.js** v18+
- **MongoDB** (local or Docker)
- **Redis** (local or Docker)

Easiest way with Docker:

```bash
docker run -d -p 27017:27017 --name mongo mongo
docker run -d -p 6379:6379  --name redis redis
```

---

## Setup & Running

### 1. Clone and install

```bash
git clone <your-repo-url>
cd payment-system
npm install
```

### 2. Configure environment

```bash
cp .env.example .env
# Edit .env if your Mongo/Redis are not on localhost
```

### 3. Start the API server (Terminal 1)

```bash
node server.js
# API available at http://localhost:3000
```

### 4. Start the Worker (Terminal 2 — must be separate)

```bash
node worker.js
# Worker listens to the BullMQ queue and processes payments
```

### 5. Run tests

```bash
npm test
# No running Mongo/Redis needed — everything is mocked in tests
```

---

## API Reference

### Create a Payment

```
POST /api/payments
```

```json
{
  "idempotencyKey": "order-123-attempt-1",
  "amount": 500,
  "currency": "USD"
}
```

Returns `201` immediately. Processing happens in the background via the worker.

**Idempotency:** Send the exact same `idempotencyKey` multiple times — you'll always get back the same payment object. No duplicates created.

---

### Get Payment Status

```
GET /api/payments/:id
```

Poll this after creating a payment. Status will be one of: `PENDING`, `PROCESSING`, `SUCCESS`, `FAILED`.

Response includes full `events[]` array showing every state transition with timestamps.

---

### Manual Retry

```
POST /api/payments/:id/retry
```

Re-queues a `FAILED` payment for another attempt (if under max retries).

---

### Webhook Callback (Gateway → Your System)

```
POST /api/webhook/payment
```

```json
{
  "paymentId": "<mongo-id>",
  "status": "SUCCESS",
  "gatewayId": "gw_abc123"
}
```

Handles duplicate callbacks (same status ignored) and conflicting callbacks (can't overwrite a terminal state like `SUCCESS` or `FAILED`).

---

## Example Flow (curl)

```bash
# 1. Create a payment
curl -X POST http://localhost:3000/api/payments \
  -H "Content-Type: application/json" \
  -d '{"idempotencyKey":"order-001","amount":500,"currency":"USD"}'

# → Returns payment with status: "PENDING" and an _id

# 2. Poll status (replace <id> with _id from above)
curl http://localhost:3000/api/payments/<id>

# → Status will move to PROCESSING → SUCCESS (or retry on failure)

# 3. Send same idempotencyKey again — no duplicate created
curl -X POST http://localhost:3000/api/payments \
  -H "Content-Type: application/json" \
  -d '{"idempotencyKey":"order-001","amount":500,"currency":"USD"}'

# → Returns the exact same payment as step 1
```

---

## How Retry Works

BullMQ automatically retries failed jobs with exponential backoff:

```
Attempt 1 fails → wait 1s → Attempt 2
Attempt 2 fails → wait 2s → Attempt 3
Attempt 3 fails → payment marked FAILED (no more retries)
```

Each attempt is recorded in the payment's `events[]` array with the failure reason.

---

## How Concurrency is Handled

When the worker picks up a job, it first acquires a Redis lock:

```
SET lock:payment:<id> 1 NX EX 30
```

- `NX` = only set if key doesn't exist (atomic)
- `EX 30` = auto-expires after 30 seconds (crash recovery)

If two workers try to process the same payment simultaneously, only one gets `OK`. The other gets `null` and throws — BullMQ retries it after the lock is released.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | API server port |
| `MONGO_URI` | `mongodb://localhost:27017/payments` | MongoDB connection string |
| `REDIS_HOST` | `localhost` | Redis host |
| `REDIS_PORT` | `6379` | Redis port |

---

## Tech Stack

- **Node.js + Express** — API layer
- **MongoDB + Mongoose** — Payment persistence
- **Redis (ioredis)** — Idempotency store + distributed locks
- **BullMQ** — Job queue with built-in retry and backoff
- **Jest + mongodb-memory-server** — Tests with in-memory DB, mocked Redis/Queue
