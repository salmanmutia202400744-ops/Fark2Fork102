const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeCode, calculateDiscount, allocateDiscount, getDiscount } = require("../src/services/couponService");
const coupon = { code: "LOCAL", active: true, kind: "PERCENT", value: 1000, min_subtotal_cents: 100, max_per_customer: null, max_redemptions: null };

test("normalizes coupon input and rejects invalid syntax", () => {
  assert.equal(normalizeCode(" local-1 "), "LOCAL-1");
  assert.equal(normalizeCode(null), null);
  assert.throws(() => normalizeCode("too many spaces"), { code: "INVALID_COUPON" });
});
test("calculates fixed and percent discounts with cent rounding", () => {
  assert.equal(calculateDiscount(coupon, 105), 11);
  assert.equal(calculateDiscount({ ...coupon, kind: "FIXED", value: 30 }, 300), 30);
});
test("rejects inactive, expired, premature, insufficient and zero-total offers", () => {
  const now = new Date("2026-11-30T00:00:00Z");
  for (const [patch, subtotal, code] of [
    [{ active: false }, 300, "INVALID_COUPON"],
    [{ ends_at: now }, 300, "COUPON_EXPIRED"],
    [{ starts_at: "2026-12-01T00:00:00Z" }, 300, "COUPON_NOT_STARTED"],
    [{}, 99, "COUPON_MINIMUM"],
    [{ value: 10000 }, 300, "COUPON_AMOUNT_UNSUPPORTED"],
  ]) assert.throws(() => calculateDiscount({ ...coupon, ...patch }, subtotal, now), { code });
});
test("allocates residual cents deterministically and fully reconciles", () => {
  const lines = ["c", "a", "b"].map((id) => ({ product: { id }, lineCents: 100 }));
  assert.deepEqual([...allocateDiscount(lines, 2)], [["a", 1], ["b", 1], ["c", 0]]);
  assert.equal([...allocateDiscount(lines, 298).values()].reduce((a, b) => a + b, 0), 298);
});
test("locks before counting redemption and rejects exhausted limit", async () => {
  const statements = [];
  const client = { query: async (statement) => {
    statements.push(statement);
    return { rows: [statements.length === 1 ? { ...coupon, max_per_customer: 1 } : { total: "3", customer: "1" }] };
  } };
  await assert.rejects(getDiscount(client, "LOCAL", "a", 300), { code: "COUPON_REDEMPTION_LIMIT" });
  assert.match(statements[0], /FOR UPDATE/);
  assert.match(statements[1], /status <> 'CANCELLED'/);
});
