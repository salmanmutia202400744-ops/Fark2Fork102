
const test = require("node:test");
const assert = require("node:assert/strict");

const databasePath = require.resolve(
  "../src/config/database"
);

let currentUsage = {};
let inserted = 0;
let lockAcquired = false;

const mockDatabase = {
  async withTransaction(callback) {
    return callback({
      async query(sql, params) {
        if (sql.includes("pg_advisory_xact_lock")) {
          lockAcquired = true;

          return {
            rows: [],
            rowCount: 1
          };
        }

        if (sql.includes("COUNT(*) FILTER")) {
          assert.equal(lockAcquired, true);

          return {
            rows: [currentUsage],
            rowCount: 1
          };
        }

        if (sql.includes("INSERT INTO")) {
          inserted++;

          return {
            rows: [
              {
                id: "mock-quota-request"
              }
            ],
            rowCount: 1
          };
        }

        throw new Error(
          "Unexpected database query"
        );
      }
    });
  }
};

// Replace the database dependency in this
// isolated test process. No Supabase connection.
require.cache[databasePath] = {
  id: databasePath,
  filename: databasePath,
  loaded: true,
  exports: mockDatabase
};

const {
  LIMITS,
  estimateInputTokens,
  reserveRequest
} = require("../src/services/aiQuotaService");

const USER_ID =
  "9b931ab5-d065-42ca-a69d-be01bddd3337";

const MODEL = "gemini-3.5-flash-lite";

function setUsage(overrides = {}) {
  inserted = 0;
  lockAcquired = false;

  currentUsage = {
    global_rpm: 0,
    global_rpd: 0,
    global_tpm: 0,
    user_rpm: 0,
    user_rpd: 0,
    ...overrides
  };
}

async function expectRejected(code) {
  await assert.rejects(
    reserveRequest(
      USER_ID,
      MODEL,
      1000
    ),
    (error) => {
      assert.equal(error.code, code);
      return true;
    }
  );

  assert.equal(inserted, 0);
}

test("Token estimation returns a positive integer", () => {
  const tokens = estimateInputTokens(
    "Farm2Fork AI",
    "Suggest a vegetable recipe"
  );

  assert.ok(Number.isInteger(tokens));
  assert.ok(tokens > 0);
});

test("Valid request reserves quota", async () => {
  setUsage();

  const id = await reserveRequest(
    USER_ID,
    MODEL,
    1000
  );

  assert.equal(id, "mock-quota-request");
  assert.equal(inserted, 1);
  assert.equal(lockAcquired, true);
});

test("Global daily limit rejects request", async () => {
  setUsage({
    global_rpd: LIMITS.GLOBAL_RPD
  });

  await expectRejected("AI_DAILY_LIMIT");
});

test("User daily limit rejects request", async () => {
  setUsage({
    user_rpd: LIMITS.USER_RPD
  });

  await expectRejected("AI_USER_DAILY_LIMIT");
});

test("Global minute limit rejects request", async () => {
  setUsage({
    global_rpm: LIMITS.GLOBAL_RPM
  });

  await expectRejected("AI_MINUTE_LIMIT");
});

test("User minute limit rejects request", async () => {
  setUsage({
    user_rpm: LIMITS.USER_RPM
  });

  await expectRejected("AI_USER_MINUTE_LIMIT");
});

test("Global token limit rejects request", async () => {
  setUsage({
    global_tpm: LIMITS.GLOBAL_TPM - 500
  });

  await expectRejected("AI_TOKEN_LIMIT");
});

test("Oversized prompt is rejected", async () => {
  setUsage();

  await assert.rejects(
    reserveRequest(
      USER_ID,
      MODEL,
      LIMITS.MAX_INPUT_ESTIMATE + 1
    ),
    (error) => {
      assert.equal(
        error.code,
        "AI_PROMPT_TOO_LARGE"
      );

      return true;
    }
  );

  assert.equal(inserted, 0);
});

test("Request immediately below daily limit is allowed", async () => {
  setUsage({
    global_rpd: LIMITS.GLOBAL_RPD - 1
  });

  const id = await reserveRequest(
    USER_ID,
    MODEL,
    1000
  );

  assert.equal(id, "mock-quota-request");
  assert.equal(inserted, 1);
});

test("Request exactly within token allowance is allowed", async () => {
  setUsage({
    global_tpm: LIMITS.GLOBAL_TPM - 1000
  });

  const id = await reserveRequest(
    USER_ID,
    MODEL,
    1000
  );

  assert.equal(id, "mock-quota-request");
  assert.equal(inserted, 1);
});
