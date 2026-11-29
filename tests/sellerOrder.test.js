
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  deriveParentStatus
} = require("../src/services/sellerOrderService");

// ============================================
// SINGLE SELLER
// ============================================

test("Single confirmed seller keeps order confirmed", () => {
  assert.equal(
    deriveParentStatus(["CONFIRMED"]),
    "CONFIRMED"
  );
});

test("Single processing seller updates parent to processing", () => {
  assert.equal(
    deriveParentStatus(["PROCESSING"]),
    "PROCESSING"
  );
});

test("Single shipped seller updates parent to shipped", () => {
  assert.equal(
    deriveParentStatus(["SHIPPED"]),
    "SHIPPED"
  );
});

test("Single delivered seller completes parent order", () => {
  assert.equal(
    deriveParentStatus(["DELIVERED"]),
    "DELIVERED"
  );
});

// ============================================
// MULTI-SELLER FULFILLMENT
// ============================================

test("All confirmed seller orders remain confirmed", () => {
  assert.equal(
    deriveParentStatus([
      "CONFIRMED",
      "CONFIRMED"
    ]),
    "CONFIRMED"
  );
});

test("One processing seller starts parent fulfillment", () => {
  assert.equal(
    deriveParentStatus([
      "PROCESSING",
      "CONFIRMED"
    ]),
    "PROCESSING"
  );
});

test("Shipped and processing sellers remain processing", () => {
  assert.equal(
    deriveParentStatus([
      "SHIPPED",
      "PROCESSING"
    ]),
    "PROCESSING"
  );
});

test("Delivered and confirmed sellers remain processing", () => {
  assert.equal(
    deriveParentStatus([
      "DELIVERED",
      "CONFIRMED"
    ]),
    "PROCESSING"
  );
});

test("Delivered and processing sellers remain processing", () => {
  assert.equal(
    deriveParentStatus([
      "DELIVERED",
      "PROCESSING"
    ]),
    "PROCESSING"
  );
});

test("All shipped seller orders become shipped", () => {
  assert.equal(
    deriveParentStatus([
      "SHIPPED",
      "SHIPPED"
    ]),
    "SHIPPED"
  );
});

test("Delivered and shipped sellers remain shipped", () => {
  assert.equal(
    deriveParentStatus([
      "DELIVERED",
      "SHIPPED"
    ]),
    "SHIPPED"
  );
});

test("All delivered seller orders complete parent order", () => {
  assert.equal(
    deriveParentStatus([
      "DELIVERED",
      "DELIVERED",
      "DELIVERED"
    ]),
    "DELIVERED"
  );
});

// ============================================
// SAFETY CHECKS
// ============================================

test("Empty seller orders require manual review", () => {
  assert.throws(
    () => deriveParentStatus([]),

    error =>
      error.code === "ORDER_REVIEW_REQUIRED"
  );
});

test("Invalid seller order collection is rejected", () => {
  assert.throws(
    () => deriveParentStatus(null),

    error =>
      error.code === "ORDER_REVIEW_REQUIRED"
  );
});

test("Pending seller orders require review", () => {
  assert.throws(
    () => deriveParentStatus([
      "PENDING",
      "PROCESSING"
    ]),

    error =>
      error.code === "ORDER_REVIEW_REQUIRED"
  );
});

test("Cancelled seller orders require review", () => {
  assert.throws(
    () => deriveParentStatus([
      "CANCELLED",
      "DELIVERED"
    ]),

    error =>
      error.code === "ORDER_REVIEW_REQUIRED"
  );
});

test("Refunded seller orders require review", () => {
  assert.throws(
    () => deriveParentStatus([
      "REFUNDED",
      "SHIPPED"
    ]),

    error =>
      error.code === "ORDER_REVIEW_REQUIRED"
  );
});
