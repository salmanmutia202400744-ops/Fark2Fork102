
const test = require("node:test");

const assert = require("node:assert/strict");

const { randomUUID } = require("node:crypto");

const {
  createInventoryService,
  validateAdjustment,
  assertSameRequest
} = require(
  "../src/services/inventoryService"
);

const PRODUCT_ID =
  "00000000-0000-4000-8000-000000000001";

const SECOND_PRODUCT_ID =
  "00000000-0000-4000-8000-000000000002";

const USER_ID =
  "00000000-0000-4000-8000-000000000003";

const REQUEST_KEY =
  "00000000-0000-4000-8000-000000000004";

const seller = {
  id: USER_ID,
  role: "SELLER"
};

const reason =
  "Farmer-confirmed AI-assisted restock";

function makeAdjustment(overrides = {}) {
  return {
    change: 10,
    reason,
    idempotency_key: REQUEST_KEY,
    ...overrides
  };
}

function hasCode(code) {
  return error => error.code === code;
}

// ============================================
// MOCK TRANSACTION DATABASE
// ============================================

function createMockDatabase(
  initialStock = 20
) {
  const state = {
    stock: initialStock,
    transactions: [],
    updates: 0,
    locks: 0,
    failInsert: false,
    authorized: true
  };

  const catalog = {
    async getAuthorizedProduct() {
      if (!state.authorized) {
        const error = new Error(
          "Access denied"
        );

        error.code = "FORBIDDEN";

        throw error;
      }

      return {
        id: PRODUCT_ID
      };
    }
  };

  const db = {
    async withTransaction(callback) {
      const snapshot = {
        stock: state.stock,

        transactions:
          structuredClone(
            state.transactions
          ),

        updates: state.updates
      };

      const client = {
        async query(sql, params = []) {
          const text = sql
            .replace(/\s+/g, " ")
            .trim();

          if (
            text.includes(
              "pg_advisory_xact_lock"
            )
          ) {
            state.locks += 1;

            return {
              rows: [],
              rowCount: 1
            };
          }

          if (
            text.includes(
              "FROM public.products p"
            )
          ) {
            return {
              rows: [
                {
                  id: params[0],

                  stock_quantity:
                    state.stock
                }
              ],

              rowCount: 1
            };
          }

          if (
            text.includes(
              "FROM public.inventory_transactions"
            )
          ) {
            const existing =
              state.transactions.find(
                row =>
                  row.user_id === params[0] &&
                  row.idempotency_key ===
                    params[1]
              );

            return {
              rows: existing
                ? [existing]
                : [],

              rowCount: existing ? 1 : 0
            };
          }

          if (
            text.includes(
              "FROM pg_enum"
            )
          ) {
            return {
              rows: [
                {
                  enumlabel: "STOCK_IN"
                },
                {
                  enumlabel: "STOCK_OUT"
                },
                {
                  enumlabel: "ADJUSTMENT"
                }
              ],

              rowCount: 3
            };
          }

          if (
            text.startsWith(
              "UPDATE public.products"
            )
          ) {
            state.stock = params[0];

            state.updates += 1;

            return {
              rows: [],
              rowCount: 1
            };
          }

          if (
            text.startsWith(
              "INSERT INTO public.inventory_transactions"
            )
          ) {
            if (state.failInsert) {
              throw new Error(
                "Simulated audit insertion failure"
              );
            }

            const row = {
              id: randomUUID(),

              product_id: params[0],

              user_id: params[1],

              transaction_type: params[2],

              quantity: params[3],

              previous_quantity: params[4],

              new_quantity: params[5],

              notes: params[6],

              idempotency_key: params[7],

              created_at:
                new Date().toISOString()
            };

            state.transactions.push(row);

            return {
              rows: [row],
              rowCount: 1
            };
          }

          throw new Error(
            `Unexpected mock SQL: ${text}`
          );
        }
      };

      try {
        return await callback(client);

      } catch (error) {
        state.stock = snapshot.stock;

        state.transactions =
          snapshot.transactions;

        state.updates = snapshot.updates;

        throw error;
      }
    }
  };

  return {
    state,

    service: createInventoryService({
      db,
      catalog
    })
  };
}

// ============================================
// VALIDATION TESTS
// ============================================

test(
  "Accepts valid integer stock adjustments",
  () => {
    const result = validateAdjustment(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    assert.equal(result.change, 10);

    assert.equal(
      result.idempotencyKey,
      REQUEST_KEY
    );
  }
);

test(
  "Rejects customer inventory adjustments",
  () => {
    assert.throws(
      () => validateAdjustment(
        PRODUCT_ID,

        {
          ...seller,
          role: "CUSTOMER"
        },

        makeAdjustment()
      ),

      hasCode("FORBIDDEN")
    );
  }
);

test(
  "Rejects zero stock changes",
  () => {
    assert.throws(
      () => validateAdjustment(
        PRODUCT_ID,
        seller,
        makeAdjustment({
          change: 0
        })
      ),

      hasCode("INVALID_STOCK_CHANGE")
    );
  }
);

test(
  "Rejects fractional stock changes",
  () => {
    assert.throws(
      () => validateAdjustment(
        PRODUCT_ID,
        seller,
        makeAdjustment({
          change: 1.5
        })
      ),

      hasCode("INVALID_STOCK_CHANGE")
    );
  }
);

test(
  "Rejects invalid request UUIDs",
  () => {
    assert.throws(
      () => validateAdjustment(
        PRODUCT_ID,
        seller,
        makeAdjustment({
          idempotency_key: "invalid"
        })
      ),

      hasCode("INVALID_IDEMPOTENCY_KEY")
    );
  }
);

test(
  "Rejects invalid product UUIDs",
  () => {
    assert.throws(
      () => validateAdjustment(
        "invalid-product",
        seller,
        makeAdjustment()
      ),

      hasCode("INVALID_PRODUCT_ID")
    );
  }
);

// ============================================
// INVENTORY SERVICE TESTS
// ============================================

test(
  "First stock receipt updates inventory once",
  async () => {
    const { state, service } =
      createMockDatabase();

    const result = await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    assert.equal(
      result.previous_quantity,
      20
    );

    assert.equal(
      result.new_quantity,
      30
    );

    assert.equal(
      result.replayed,
      false
    );

    assert.equal(state.stock, 30);

    assert.equal(state.updates, 1);

    assert.equal(
      state.transactions.length,
      1
    );
  }
);

test(
  "Identical receipt replay does not increase stock twice",
  async () => {
    const { state, service } =
      createMockDatabase();

    const first = await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    const second = await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    assert.equal(
      second.replayed,
      true
    );

    assert.equal(
      second.transaction_id,
      first.transaction_id
    );

    assert.equal(state.stock, 30);

    assert.equal(state.updates, 1);

    assert.equal(
      state.transactions.length,
      1
    );
  }
);

test(
  "Reusing key with changed quantity is rejected",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    await assert.rejects(
      service.adjustStock(
        PRODUCT_ID,
        seller,
        makeAdjustment({
          change: 5
        })
      ),

      hasCode("IDEMPOTENCY_KEY_CONFLICT")
    );

    assert.equal(state.stock, 30);

    assert.equal(
      state.transactions.length,
      1
    );
  }
);

test(
  "Reusing key for another product is rejected",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    await assert.rejects(
      service.adjustStock(
        SECOND_PRODUCT_ID,
        seller,
        makeAdjustment()
      ),

      hasCode("IDEMPOTENCY_KEY_CONFLICT")
    );

    assert.equal(
      state.transactions.length,
      1
    );
  }
);

test(
  "Reusing key with changed reason is rejected",
  () => {
    assert.throws(
      () => assertSameRequest(
        {
          product_id: PRODUCT_ID,
          previous_quantity: 20,
          new_quantity: 30,
          notes: reason
        },

        PRODUCT_ID,

        {
          change: 10,
          reason: "Different receipt"
        }
      ),

      hasCode("IDEMPOTENCY_KEY_CONFLICT")
    );
  }
);

test(
  "A different receipt key permits a new adjustment",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment({
        idempotency_key: randomUUID()
      })
    );

    assert.equal(state.stock, 40);

    assert.equal(
      state.transactions.length,
      2
    );
  }
);

test(
  "Replaying an earlier receipt returns its original result",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment({
        idempotency_key: randomUUID()
      })
    );

    const replay = await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    assert.equal(
      replay.new_quantity,
      30
    );

    assert.equal(
      replay.replayed,
      true
    );

    assert.equal(state.stock, 40);
  }
);

test(
  "Insufficient inventory is rejected",
  async () => {
    const { state, service } =
      createMockDatabase();

    await assert.rejects(
      service.adjustStock(
        PRODUCT_ID,
        seller,
        makeAdjustment({
          change: -21
        })
      ),

      hasCode("INSUFFICIENT_STOCK")
    );

    assert.equal(state.stock, 20);

    assert.equal(
      state.transactions.length,
      0
    );
  }
);

test(
  "Stock deduction preserves positive audit quantity",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment({
        change: -5
      })
    );

    assert.equal(state.stock, 15);

    assert.equal(
      state.transactions[0].quantity,
      5
    );

    assert.equal(
      state.transactions[0].transaction_type,
      "STOCK_OUT"
    );
  }
);

test(
  "Audit insertion failure rolls back stock adjustment",
  async () => {
    const { state, service } =
      createMockDatabase();

    state.failInsert = true;

    await assert.rejects(
      service.adjustStock(
        PRODUCT_ID,
        seller,
        makeAdjustment()
      ),

      /Simulated audit insertion failure/
    );

    assert.equal(state.stock, 20);

    assert.equal(state.updates, 0);

    assert.equal(
      state.transactions.length,
      0
    );
  }
);

test(
  "Unauthorized product access prevents stock changes",
  async () => {
    const { state, service } =
      createMockDatabase();

    state.authorized = false;

    await assert.rejects(
      service.adjustStock(
        PRODUCT_ID,
        seller,
        makeAdjustment()
      ),

      hasCode("FORBIDDEN")
    );

    assert.equal(state.stock, 20);

    assert.equal(
      state.transactions.length,
      0
    );
  }
);

test(
  "Rejects stock exceeding PostgreSQL integer range",
  async () => {
    const { state, service } =
      createMockDatabase(2147483647);

    await assert.rejects(
      service.adjustStock(
        PRODUCT_ID,
        seller,
        makeAdjustment()
      ),

      hasCode("STOCK_LIMIT_EXCEEDED")
    );

    assert.equal(
      state.stock,
      2147483647
    );
  }
);

test(
  "Legacy inventory callers remain compatible without keys",
  async () => {
    const { state, service } =
      createMockDatabase();

    const result = await service.adjustStock(
      PRODUCT_ID,
      seller,
      {
        change: 5,
        reason: "Manual adjustment"
      }
    );

    assert.equal(
      result.new_quantity,
      25
    );

    assert.equal(
      result.idempotency_key,
      null
    );

    assert.equal(
      state.transactions.length,
      1
    );
  }
);

test(
  "An idempotent adjustment acquires a transaction lock",
  async () => {
    const { state, service } =
      createMockDatabase();

    await service.adjustStock(
      PRODUCT_ID,
      seller,
      makeAdjustment()
    );

    assert.equal(
      state.locks,
      1
    );
  }
);
