
const test = require("node:test");

const assert =
  require("node:assert/strict");

const {
  toCentavos,

  validateProviderPayment

} = require(
  "../src/services/paymentVerificationService"
);

const PAYMENT_ID =
  "a8a680c3-8727-447d-985c-2177937fbf33";

const ORDER_ID =
  "55c747f5-3eed-4702-808d-adfde681c746";

function expectedPayment() {
  return {
    paymentId: PAYMENT_ID,

    reference: ORDER_ID,

    amount: "45.00"
  };
}

function providerPayment() {
  return {
    id: PAYMENT_ID,

    requestReferenceNumber:
      ORDER_ID,

    amount: 45,

    currency: "PHP",

    status: "PAYMENT_SUCCESS",

    isPaid: true
  };
}

test(
  "Converts whole peso amounts to centavos",
  () => {
    assert.equal(
      toCentavos(45),
      4500
    );
  }
);

test(
  "Converts decimal peso amounts",
  () => {
    assert.equal(
      toCentavos("79.98"),
      7998
    );
  }
);

test(
  "Accepts trailing decimal zeroes",
  () => {
    assert.equal(
      toCentavos("45.0000"),
      4500
    );
  }
);

test(
  "Rejects negative payment amounts",
  () => {
    assert.equal(
      toCentavos(-45),
      null
    );
  }
);

test(
  "Rejects excessive payment decimals",
  () => {
    assert.equal(
      toCentavos("45.001"),
      null
    );
  }
);

test(
  "Rejects invalid amounts",
  () => {
    for (const value of [
      null,
      undefined,
      "",
      " ",
      true,
      [],
      {},
      NaN,
      Infinity,
      "invalid"
    ]) {
      assert.equal(
        toCentavos(value),
        null
      );
    }
  }
);

test(
  "Rejects amounts exceeding safe integer range",
  () => {
    assert.equal(
      toCentavos("99999999999999999"),
      null
    );
  }
);

test(
  "Accepts a fully verified Maya payment",
  () => {
    const result =
      validateProviderPayment(
        providerPayment(),

        expectedPayment()
      );

    assert.equal(
      result.verified,
      true
    );
  }
);

test(
  "Rejects a different provider payment ID",
  () => {
    const provider =
      providerPayment();

    provider.id =
      "wrong-payment-id";

    const result =
      validateProviderPayment(
        provider,

        expectedPayment()
      );

    assert.equal(
      result.verified,
      false
    );

    assert.equal(
      result.checks.payment_id,
      false
    );
  }
);

test(
  "Rejects a different merchant reference",
  () => {
    const provider =
      providerPayment();

    provider.requestReferenceNumber =
      "another-order";

    const result =
      validateProviderPayment(
        provider,

        expectedPayment()
      );

    assert.equal(
      result.checks.reference,
      false
    );
  }
);

test(
  "Rejects an underpayment",
  () => {
    const provider =
      providerPayment();

    provider.amount = 44.99;

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects an overpayment",
  () => {
    const provider =
      providerPayment();

    provider.amount = 45.01;

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects incorrect payment currency",
  () => {
    const provider =
      providerPayment();

    provider.currency = "USD";

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects zero-value successful payments",
  () => {
    const provider =
      providerPayment();

    const expected =
      expectedPayment();

    provider.amount = 0;

    expected.amount = 0;

    assert.equal(
      validateProviderPayment(
        provider,
        expected
      ).verified,

      false
    );
  }
);

test(
  "Rejects unpaid transactions",
  () => {
    const provider =
      providerPayment();

    provider.isPaid = false;

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects string values instead of boolean isPaid",
  () => {
    const provider =
      providerPayment();

    provider.isPaid = "true";

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects pending and unsuccessful payment statuses",
  () => {
    const statuses = [
      "PENDING_TOKEN",
      "PENDING_PAYMENT",
      "PAYMENT_PROCESSING",
      "FOR_AUTHENTICATION",
      "AUTH_FAILED",
      "AUTHORIZED",
      "PAYMENT_FAILED",
      "PAYMENT_CANCELLED",
      "PAYMENT_EXPIRED",
      "VOIDED",
      "REFUNDED"
    ];

    for (const status of statuses) {
      const provider =
        providerPayment();

      provider.status = status;

      assert.equal(
        validateProviderPayment(
          provider,

          expectedPayment()
        ).verified,

        false,

        `Unexpected acceptance: ${status}`
      );
    }
  }
);

test(
  "Rejects missing payment status",
  () => {
    const provider =
      providerPayment();

    delete provider.status;

    assert.equal(
      validateProviderPayment(
        provider,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Rejects missing provider response",
  () => {
    assert.equal(
      validateProviderPayment(
        null,

        expectedPayment()
      ).verified,

      false
    );
  }
);

test(
  "Accepts matching numeric and decimal string amounts",
  () => {
    const provider =
      providerPayment();

    const expected =
      expectedPayment();

    provider.amount = "79.98";

    expected.amount = 79.98;

    assert.equal(
      validateProviderPayment(
        provider,
        expected
      ).verified,

      true
    );
  }
);
