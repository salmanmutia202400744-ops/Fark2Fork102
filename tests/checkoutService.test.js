
const test = require("node:test");

const assert = require(
  "node:assert/strict"
);

const database = require(
  "../src/config/database"
);

const {
  createCheckoutOrder,
  toCentavos,
  consolidateCartItems,
  validateCheckoutProduct,
  buildOrderLines,
  reserveProduct
} = require(
  "../src/services/checkoutService"
);

// ============================================
// TEST FIXTURES
// ============================================

const PRODUCT_ID =
  "29d7e51f-4777-4d69-9440-ec7ffebc2b12";

const USER_ID =
  "9b931ab5-d065-42ca-a69d-be01bddd3337";

const ORDER_ID =
  "d3ca1a32-4eea-4ce1-8a89-eeb6d44a7d87";

function product(overrides = {}) {
  return {
    id: PRODUCT_ID,

    name: "Fresh Pechay",

    unit: "Bundle",

    price: "45.00",

    stock_quantity: 13,

    status: "ACTIVE",

    minimum_order_quantity: "1.00",

    seller_verification_status:
      "APPROVED",

    seller_id:
      "76050e93-0938-4ca5-bbec-9c3238665f61",

    is_expired: false,

    ...overrides
  };
}

function item(quantity = 1) {
  return {
    product_id: PRODUCT_ID,

    quantity
  };
}

function line(quantity = 1) {
  return {
    product: product(),

    quantity,

    priceCents: 4500,

    lineCents: 4500 * quantity
  };
}

// ============================================
// MONEY TESTS
// ============================================

test(
  "Converts marketplace prices into centavos",
  () => {
    assert.equal(
      toCentavos("79.98"),

      7998
    );
  }
);

test(
  "Rejects negative product prices",
  () => {
    assert.throws(
      () => toCentavos(-45),

      {
        code: "INVALID_PRODUCT_PRICE"
      }
    );
  }
);

test(
  "Rejects nonnumeric product prices",
  () => {
    assert.throws(
      () => toCentavos("invalid"),

      {
        code: "INVALID_PRODUCT_PRICE"
      }
    );
  }
);

test(
  "Rejects excessive price precision",
  () => {
    assert.throws(
      () => toCentavos("45.123"),

      {
        code: "INVALID_PRODUCT_PRICE"
      }
    );
  }
);

// ============================================
// CART CONSOLIDATION TESTS
// ============================================

test(
  "Consolidates duplicate cart product quantities",
  () => {
    const result =
      consolidateCartItems([
        item(1),

        item(2)
      ]);

    assert.equal(
      result.length,

      1
    );

    assert.equal(
      result[0].quantity,

      3
    );
  }
);

test(
  "Rejects zero cart quantities",
  () => {
    assert.throws(
      () => consolidateCartItems([
        item(0)
      ]),

      {
        code: "INVALID_CART_QUANTITY"
      }
    );
  }
);

test(
  "Rejects negative cart quantities",
  () => {
    assert.throws(
      () => consolidateCartItems([
        item(-1)
      ]),

      {
        code: "INVALID_CART_QUANTITY"
      }
    );
  }
);

test(
  "Rejects fractional cart quantities",
  () => {
    assert.throws(
      () => consolidateCartItems([
        item(1.5)
      ]),

      {
        code: "INVALID_CART_QUANTITY"
      }
    );
  }
);

// ============================================
// PRODUCT VALIDATION TESTS
// ============================================

test(
  "Accepts available products with sufficient stock",
  () => {
    assert.doesNotThrow(
      () => validateCheckoutProduct(
        product(),

        1
      )
    );
  }
);

test(
  "Rejects missing marketplace products",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        null,

        1
      ),

      {
        code: "PRODUCT_NOT_AVAILABLE"
      }
    );
  }
);

test(
  "Rejects archived products",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        product({
          status: "ARCHIVED"
        }),

        1
      ),

      {
        code: "PRODUCT_NOT_AVAILABLE"
      }
    );
  }
);

test(
  "Rejects products from unapproved sellers",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        product({
          seller_verification_status:
            "PENDING"
        }),

        1
      ),

      {
        code: "SELLER_NOT_AVAILABLE"
      }
    );
  }
);

test(
  "Rejects expired marketplace products",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        product({
          is_expired: true
        }),

        1
      ),

      {
        code: "PRODUCT_EXPIRED"
      }
    );
  }
);

test(
  "Rejects quantities below minimum order requirement",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        product({
          minimum_order_quantity:
            "2.00"
        }),

        1
      ),

      {
        code: "MINIMUM_ORDER_QUANTITY"
      }
    );
  }
);

test(
  "Rejects insufficient available stock",
  () => {
    assert.throws(
      () => validateCheckoutProduct(
        product(),

        100
      ),

      {
        code: "INSUFFICIENT_STOCK"
      }
    );
  }
);

test(
  "Accepts quantity equal to available stock",
  () => {
    assert.doesNotThrow(
      () => validateCheckoutProduct(
        product(),

        13
      )
    );
  }
);

// ============================================
// ORDER TOTAL TESTS
// ============================================

test(
  "Calculates order total from actual marketplace prices",
  () => {
    const result =
      buildOrderLines(
        [item(2)],

        [product()]
      );

    assert.equal(
      result.subtotalCents,

      9000
    );
  }
);

test(
  "Rejects duplicate quantities exceeding stock",
  () => {
    assert.throws(
      () => buildOrderLines(
        [
          item(10),

          item(10)
        ],

        [product()]
      ),

      {
        code: "INSUFFICIENT_STOCK"
      }
    );
  }
);

test(
  "Uses exact centavo arithmetic for order totals",
  () => {
    const result =
      buildOrderLines(
        [item(3)],

        [
          product({
            price: "79.98"
          })
        ]
      );

    assert.equal(
      result.subtotalCents,

      23994
    );
  }
);

test(
  "Rejects an order with zero total amount",
  () => {
    assert.throws(
      () => buildOrderLines(
        [item(1)],

        [
          product({
            price: "0.00"
          })
        ]
      ),

      {
        code: "INVALID_ORDER_AMOUNT"
      }
    );
  }
);

// ============================================
// INVENTORY AUDIT TESTS
// ============================================

test(
  "Creates reservation and inventory deduction audit",
  async () => {
    const calls = [];

    const client = {
      async query(sql, params) {
        calls.push({
          sql,

          params
        });

        if (
          sql.includes(
            "UPDATE public.products"
          )
        ) {
          return {
            rowCount: 1,

            rows: [
              {
                stock_quantity: 12
              }
            ]
          };
        }

        if (
          sql.includes(
            "INSERT INTO public.inventory_reservations"
          )
        ) {
          return {
            rowCount: 1,

            rows: [
              {
                id: "reservation-1"
              }
            ]
          };
        }

        if (
          sql.includes(
            "INSERT INTO public.inventory_transactions"
          )
        ) {
          return {
            rowCount: 1,

            rows: [
              {
                id: "transaction-1"
              }
            ]
          };
        }

        throw new Error(
          "Unexpected query"
        );
      }
    };

    const result =
      await reserveProduct(
        client,

        USER_ID,

        ORDER_ID,

        line()
      );

    assert.equal(
      calls.length,

      3
    );

    assert.equal(
      result.previous_quantity,

      13
    );

    assert.equal(
      result.new_quantity,

      12
    );

    assert.equal(
      result.transaction_id,

      "transaction-1"
    );

    assert.equal(
      result.reservation_id,

      "reservation-1"
    );

    const audit = calls[2];

    assert.ok(
      audit.sql.includes("'ORDER'")
    );

    assert.equal(
      audit.params[2],

      1
    );

    assert.equal(
      audit.params[3],

      13
    );

    assert.equal(
      audit.params[4],

      12
    );

    assert.equal(
      audit.params[5],

      ORDER_ID
    );
  }
);

test(
  "Rejects checkout when inventory update affects no products",
  async () => {
    const client = {
      async query() {
        return {
          rowCount: 0,

          rows: []
        };
      }
    };

    await assert.rejects(
      () => reserveProduct(
        client,

        USER_ID,

        ORDER_ID,

        line()
      ),

      {
        code: "INVENTORY_CHANGED"
      }
    );
  }
);

test(
  "Rejects inconsistent stock deduction results",
  async () => {
    const client = {
      async query() {
        return {
          rowCount: 1,

          rows: [
            {
              stock_quantity: 10
            }
          ]
        };
      }
    };

    await assert.rejects(
      () => reserveProduct(
        client,

        USER_ID,

        ORDER_ID,

        line()
      ),

      /Inventory deduction verification failed/
    );
  }
);

test(
  "Propagates inventory audit failure to transaction caller",
  async () => {
    const client = {
      async query(sql) {
        if (
          sql.includes(
            "UPDATE public.products"
          )
        ) {
          return {
            rowCount: 1,

            rows: [
              {
                stock_quantity: 12
              }
            ]
          };
        }

        if (
          sql.includes(
            "INSERT INTO public.inventory_reservations"
          )
        ) {
          return {
            rowCount: 1,

            rows: [
              {
                id: "reservation-1"
              }
            ]
          };
        }

        throw new Error(
          "Audit insertion failed"
        );
      }
    };

    await assert.rejects(
      () => reserveProduct(
        client,

        USER_ID,

        ORDER_ID,

        line()
      ),

      /Audit insertion failed/
    );
  }
);

// ============================================
// IDEMPOTENCY TESTS
// ============================================

test(
  "Existing checkout request returns original order without deducting stock",
  async () => {
    const original =
      database.withTransaction;

    const calls = [];

    database.withTransaction =
      async callback => callback({
        async query(sql, params) {
          calls.push({
            sql,
            params
          });

          if (
            sql.includes(
              "pg_advisory_xact_lock"
            )
          ) {
            return {
              rows: [],

              rowCount: 1
            };
          }

          return {
            rowCount: 1,

            rows: [
              {
                id: ORDER_ID,

                order_number:
                  "F2F-TEST",

                total_amount:
                  "45.00",

                status:
                  "PENDING",

                address_id:
                  "address-1"
              }
            ]
          };
        }
      });

    try {
      const result =
        await createCheckoutOrder(
          USER_ID,

          "address-1",

          "checkout-key"
        );

      assert.equal(
        result.already_created,

        true
      );

      assert.equal(
        result.id,

        ORDER_ID
      );

      assert.equal(
        calls.length,

        2
      );

      assert.ok(
        !calls.some(
          call => call.sql.includes(
            "UPDATE public.products"
          )
        )
      );

    } finally {
      database.withTransaction =
        original;
    }
  }
);

test(
  "Reusing checkout key with another address is rejected",
  async () => {
    const original =
      database.withTransaction;

    database.withTransaction =
      async callback => callback({
        async query(sql) {
          if (
            sql.includes(
              "pg_advisory_xact_lock"
            )
          ) {
            return {
              rows: [],

              rowCount: 1
            };
          }

          return {
            rowCount: 1,

            rows: [
              {
                id: ORDER_ID,

                address_id:
                  "address-1"
              }
            ]
          };
        }
      });

    try {
      await assert.rejects(
        () => createCheckoutOrder(
          USER_ID,

          "address-2",

          "checkout-key"
        ),

        {
          code: "IDEMPOTENCY_KEY_CONFLICT"
        }
      );

    } finally {
      database.withTransaction =
        original;
    }
  }
);
