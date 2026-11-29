const test = require("node:test");
const assert = require("node:assert/strict");

const {
  validateUnsuccessfulPayment
} = require("../src/services/paymentRecoveryService");

const expected = {
  paymentId: "1a3f4d0a-f8f4-4132-b8be-52ce47bba37b",
  reference: "d3ca1a32-4eea-4ce1-8a89-eeb6d44a7d87",
  amount: "45.00"
};

function provider(overrides = {}) {
  return {
    id: expected.paymentId,
    requestReferenceNumber: expected.reference,
    amount: 45,
    currency: "PHP",
    status: "PAYMENT_FAILED",
    isPaid: false,
    ...overrides
  };
}

test("Accepts verified failed payment", () => {
  const result = validateUnsuccessfulPayment(
    provider(),
    expected
  );

  assert.equal(result.valid, true);
  assert.equal(result.payment_status, "FAILED");
});

test("Accepts verified expired payment", () => {
  const result = validateUnsuccessfulPayment(
    provider({
      status: "PAYMENT_EXPIRED"
    }),
    expected
  );

  assert.equal(result.valid, true);
  assert.equal(result.payment_status, "CANCELLED");
});

test("Accepts verified cancelled payment", () => {
  const result = validateUnsuccessfulPayment(
    provider({
      status: "PAYMENT_CANCELLED"
    }),
    expected
  );

  assert.equal(result.valid, true);
  assert.equal(result.payment_status, "CANCELLED");
});

const invalidStatuses = [
  "PAYMENT_SUCCESS",
  "PENDING_PAYMENT",
  "PENDING_TOKEN",
  "PAYMENT_PROCESSING",
  "AUTHORIZED",
  "CAPTURED",
  "FOR_AUTHENTICATION",
  "REFUNDED",
  "VOIDED",
  "UNKNOWN"
];

for (const status of invalidStatuses) {
  test(`Does not recover ${status}`, () => {
    const result = validateUnsuccessfulPayment(
      provider({ status }),
      expected
    );

    assert.equal(result.valid, false);
  });
}

test("Rejects mismatched provider ID", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ id: "invalid" }),
      expected
    ).valid,
    false
  );
});

test("Rejects mismatched merchant reference", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({
        requestReferenceNumber: "different-order"
      }),
      expected
    ).valid,
    false
  );
});

test("Rejects mismatched payment amount", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ amount: 44.99 }),
      expected
    ).valid,
    false
  );
});

test("Rejects mismatched currency", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ currency: "USD" }),
      expected
    ).valid,
    false
  );
});

test("Rejects paid unsuccessful status", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ isPaid: true }),
      expected
    ).valid,
    false
  );
});

test("Rejects missing paid indicator", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ isPaid: undefined }),
      expected
    ).valid,
    false
  );
});

test("Rejects nonboolean paid indicator", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ isPaid: "false" }),
      expected
    ).valid,
    false
  );
});

test("Accepts equivalent monetary representations", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ amount: "45.00" }),
      expected
    ).valid,
    true
  );
});

test("Rejects fractional centavos", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      provider({ amount: "45.001" }),
      expected
    ).valid,
    false
  );
});

test("Rejects missing provider response", () => {
  assert.equal(
    validateUnsuccessfulPayment(
      null,
      expected
    ).valid,
    false
  );
});