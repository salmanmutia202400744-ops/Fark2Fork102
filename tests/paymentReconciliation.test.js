
const test = require("node:test");

const assert = require("node:assert/strict");

const database = require(
  "../src/config/database"
);

const verification = require(
  "../src/services/paymentVerificationService"
);

const SERVICE_PATH = require.resolve(
  "../src/services/paymentReconciliationService"
);

const originalQuery = database.query;

const originalVerify =
  verification.verifyOrderPayment;

// ============================================
// TEST FIXTURES
// ============================================

function candidate(number = 1) {
  return {
    order_id: `order-${number}`,

    customer_id: `customer-${number}`,

    payment_id: `payment-${number}`,

    provider_session_id:
      `session-${number}`
  };
}

function loadService({
  candidates = [],
  verify,
  query
} = {}) {
  database.query = query || (
    async () => ({
      rows: candidates,

      rowCount: candidates.length
    })
  );

  verification.verifyOrderPayment =
    verify || (
      async () => ({
        verified: true,

        already_confirmed: false,

        provider_status:
          "PAYMENT_SUCCESS"
      })
    );

  delete require.cache[SERVICE_PATH];

  return require(SERVICE_PATH);
}

test.afterEach(() => {
  database.query = originalQuery;

  verification.verifyOrderPayment =
    originalVerify;

  delete require.cache[SERVICE_PATH];
});

// ============================================
// RECONCILIATION TESTS
// ============================================

test(
  "Empty payment batch performs no verification",
  async () => {
    let calls = 0;

    const service = loadService({
      verify: async () => {
        calls++;
      }
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.checked, 0);

    assert.equal(result.confirmed, 0);

    assert.equal(calls, 0);
  }
);

test(
  "Successful pending payment is confirmed",
  async () => {
    const service = loadService({
      candidates: [candidate()]
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.checked, 1);

    assert.equal(result.confirmed, 1);

    assert.equal(result.errors, 0);
  }
);

test(
  "Already confirmed payment is handled safely",
  async () => {
    const service = loadService({
      candidates: [candidate()],

      verify: async () => ({
        verified: true,

        already_confirmed: true,

        provider_status:
          "PAYMENT_SUCCESS"
      })
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.confirmed, 0);

    assert.equal(
      result.already_confirmed,
      1
    );
  }
);

test(
  "Pending provider payment remains unconfirmed",
  async () => {
    const service = loadService({
      candidates: [candidate()],

      verify: async () => ({
        verified: false,

        requires_review: false,

        provider_status:
          "PENDING_PAYMENT"
      })
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.confirmed, 0);

    assert.equal(
      result.not_confirmed,
      1
    );
  }
);

test(
  "Inconsistent payment requires review",
  async () => {
    const service = loadService({
      candidates: [candidate()],

      verify: async () => ({
        verified: false,

        requires_review: true,

        provider_status:
          "PAYMENT_SUCCESS"
      })
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(
      result.requires_review,
      1
    );

    assert.equal(
      result.confirmed,
      0
    );
  }
);

test(
  "Provider failure does not stop the entire batch",
  async () => {
    const service = loadService({
      candidates: [
        candidate(1),
        candidate(2)
      ],

      verify: async (
        customerId,
        orderId
      ) => {
        if (orderId === "order-1") {
          throw new Error(
            "Provider unavailable"
          );
        }

        return {
          verified: true,

          already_confirmed: false,

          provider_status:
            "PAYMENT_SUCCESS"
        };
      }
    });

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.checked, 2);

    assert.equal(result.errors, 1);

    assert.equal(result.confirmed, 1);
  }
);

test(
  "Uses saved customer and order identifiers",
  async () => {
    let received;

    const item = candidate();

    const service = loadService({
      candidates: [item],

      verify: async (
        customerId,
        orderId
      ) => {
        received = {
          customerId,
          orderId
        };

        return {
          verified: true,

          already_confirmed: false
        };
      }
    });

    await service.reconcilePendingPayments();

    assert.deepEqual(received, {
      customerId: item.customer_id,

      orderId: item.order_id
    });
  }
);

test(
  "Batch size is limited to fifty",
  async () => {
    let parameters;

    const service = loadService({
      query: async (sql, params) => {
        parameters = params;

        return {
          rows: [],
          rowCount: 0
        };
      }
    });

    await service.findPendingPayments(1000);

    assert.deepEqual(parameters, [50]);
  }
);

test(
  "Invalid batch size uses safe default",
  async () => {
    let parameters;

    const service = loadService({
      query: async (sql, params) => {
        parameters = params;

        return {
          rows: [],
          rowCount: 0
        };
      }
    });

    await service.findPendingPayments("bad");

    assert.deepEqual(parameters, [10]);
  }
);

test(
  "Reconciliation does not require Gemini",
  async () => {
    const service = loadService();

    const result =
      await service.reconcilePendingPayments();

    assert.equal(result.ai_used, false);
  }
);
