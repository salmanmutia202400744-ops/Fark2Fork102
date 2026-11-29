
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  extractBudget,
  createBudgetBasket,
  validateRecommendations
} = require("../src/services/budgetService");

const products = [
  {
    id: "ampalaya",
    name: "Fresh Ampalaya",
    price: 90,
    unit: "kg",
    stock_quantity: 20,
    minimum_order_quantity: 1,
    status: "ACTIVE"
  },
  {
    id: "pechay",
    name: "Fresh Pechay",
    price: 45,
    unit: "Bundle",
    stock_quantity: 14,
    minimum_order_quantity: 1,
    status: "ACTIVE"
  },
  {
    id: "eggplant",
    name: "Fresh Eggplant",
    price: 70,
    unit: "kg",
    stock_quantity: 20,
    minimum_order_quantity: 1,
    status: "ACTIVE"
  },
  {
    id: "tomatoes",
    name: "Fresh Red Tomatoes",
    price: 79.98,
    unit: "kg",
    stock_quantity: 100,
    minimum_order_quantity: 1,
    status: "ACTIVE"
  },
  {
    id: "mango",
    name: "Fresh Mango",
    price: 120,
    unit: "kg",
    stock_quantity: 41,
    minimum_order_quantity: 1,
    status: "ACTIVE"
  }
];

test("Extracts a customer budget", () => {
  assert.equal(
    extractBudget("I have a budget of ₱300"),
    300
  );
});

test("Extracts comma-separated budget", () => {
  assert.equal(
    extractBudget("My budget is PHP 1,500.50"),
    1500.50
  );
});

test("Extracts decimal budget", () => {
  assert.equal(
    extractBudget("Buy vegetables within ₱99.50"),
    99.50
  );
});

test("Does not interpret servings as budget", () => {
  assert.equal(
    extractBudget("Suggest a meal for four people"),
    null
  );
});

test("Creates a basket within 300 pesos", () => {
  const result = createBudgetBasket(
    products,
    300
  );

  assert.equal(result.products.length, 4);

  assert.equal(
    result.estimated_total,
    284.98
  );

  assert.equal(
    result.budget.remaining,
    15.02
  );

  assert.equal(
    result.budget.within_budget,
    true
  );
});

test("Returns empty basket when budget is too low", () => {
  const result = createBudgetBasket(
    products,
    10
  );

  assert.equal(result.products.length, 0);
  assert.equal(result.estimated_total, 0);
});

test("Rejects negative budget", () => {
  assert.throws(
    () => createBudgetBasket(products, -100),

    error => error.code === "INVALID_BUDGET"
  );
});

test("Respects minimum order quantity", () => {
  const result = createBudgetBasket(
    [{
      ...products[0],
      minimum_order_quantity: 3
    }],
    200
  );

  assert.equal(result.products.length, 0);
});

test("Excludes out-of-stock products", () => {
  const result = createBudgetBasket(
    [{
      ...products[0],
      stock_quantity: 0
    }],
    500
  );

  assert.equal(result.products.length, 0);
});

test("Excludes archived products", () => {
  const result = createBudgetBasket(
    [{
      ...products[0],
      status: "ARCHIVED"
    }],
    500
  );

  assert.equal(result.products.length, 0);
});

test("Rejects an over-budget recommendation", () => {
  const result = validateRecommendations(
    [{
      product_id: "ampalaya",
      quantity: 4
    }],
    products,
    300
  );

  assert.equal(result.accepted, false);
  assert.equal(result.products.length, 0);
  assert.equal(result.proposed_total, 360);
  assert.equal(result.exceeded_by, 60);
});

test("Accepts a recommendation exactly within budget", () => {
  const result = validateRecommendations(
    [{
      product_id: "ampalaya",
      quantity: 2
    }],
    products,
    180
  );

  assert.equal(result.accepted, true);
  assert.equal(result.estimated_total, 180);
  assert.equal(result.budget.remaining, 0);
});

test("Ignores AI-generated fake prices", () => {
  const result = validateRecommendations(
    [{
      product_id: "ampalaya",
      quantity: 1,
      price: 1
    }],
    products,
    100
  );

  assert.equal(result.estimated_total, 90);
});

test("Rejects nonexistent product IDs", () => {
  const result = validateRecommendations(
    [{
      product_id: "fake-product",
      quantity: 1
    }],
    products,
    300
  );

  assert.equal(result.products.length, 0);
  assert.equal(result.rejected.length, 1);
});

test("Prevents duplicate product recommendations", () => {
  const result = validateRecommendations(
    [
      {
        product_id: "ampalaya",
        quantity: 1
      },
      {
        product_id: "ampalaya",
        quantity: 1
      }
    ],
    products,
    300
  );

  assert.equal(result.products.length, 1);
  assert.equal(result.estimated_total, 90);
});

test("Rejects recommendations beyond available stock", () => {
  const result = validateRecommendations(
    [{
      product_id: "ampalaya",
      quantity: 100
    }],
    products,
    10000
  );

  assert.equal(result.products.length, 0);

  assert.equal(
    result.rejected[0].reason,
    "INVALID_QUANTITY_OR_STOCK"
  );
});
