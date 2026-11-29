
const test = require("node:test");

const assert = require(
  "node:assert/strict"
);

const {
  getSmartResponse
} = require(
  "../src/services/smartAssistantService"
);

const customer = {
  id: "test-customer",

  role: "CUSTOMER"
};

const products = [
  {
    id: "ampalaya",
    name: "Fresh Ampalaya",
    price: 90,
    unit: "kg",
    stock_quantity: 20,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "pechay",
    name: "Fresh Pechay",
    price: 45,
    unit: "Bundle",
    stock_quantity: 14,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "eggplant",
    name: "Fresh Eggplant (Talong)",
    price: 70,
    unit: "kg",
    stock_quantity: 20,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "tomatoes",
    name: "Fresh Red Tomatoes",
    price: 79.98,
    unit: "kg",
    stock_quantity: 100,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "mango",
    name: "Fresh Mango",
    price: 120,
    unit: "kg",
    stock_quantity: 41,
    minimum_order_quantity: 1,
    category_name: "Fruits",
    status: "ACTIVE"
  }
];

// ============================================
// TEST 1
// ============================================

test(
  "Customer budget request is handled without Gemini",
  () => {
    const result = getSmartResponse(
      customer,

      "I have a budget of ₱300",

      products
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      284.98
    );

    assert.equal(
      result.budget.remaining,
      15.02
    );

    assert.equal(
      result.products.length,
      4
    );
  }
);

// ============================================
// TEST 2
// ============================================

test(
  "Customer can shop within 100 pesos",
  () => {
    const result = getSmartResponse(
      customer,

      "What can I buy with ₱100?",

      products
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      45
    );

    assert.equal(
      result.budget.remaining,
      55
    );
  }
);

// ============================================
// TEST 3
// ============================================

test(
  "Insufficient budget returns an empty basket",
  () => {
    const result = getSmartResponse(
      customer,

      "I have a budget of ₱10",

      products
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      0
    );

    assert.equal(
      result.estimated_total,
      0
    );
  }
);

// ============================================
// TEST 4
// ============================================

test(
  "Explicit budget overrides message budget",
  () => {
    const result = getSmartResponse(
      customer,

      "I have a budget of ₱500",

      products,

      100
    );

    assert.ok(result);

    assert.equal(
      result.budget.amount,
      100
    );

    assert.equal(
      result.estimated_total,
      45
    );
  }
);

// ============================================
// TEST 5
// ============================================

test(
  "Vegetable budget excludes fruits",
  () => {
    const result = getSmartResponse(
      customer,

      "Buy vegetables within ₱500",

      products
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      4
    );

    assert.ok(
      result.products.every(
        product =>
          product.category_name ===
          "Vegetables"
      )
    );
  }
);

// ============================================
// TEST 6
// ============================================

test(
  "Complex meal request continues to Gemini",
  () => {
    const result = getSmartResponse(
      customer,

      "Suggest a meal for four people with a budget of ₱300",

      products
    );

    assert.equal(
      result,
      null
    );
  }
);

// ============================================
// TEST 7
// ============================================

test(
  "Explicit budget works without numeric message budget",
  () => {
    const result = getSmartResponse(
      customer,

      "Show products within my budget",

      products,

      300
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      284.98
    );
  }
);

// ============================================
// TEST 8
// ============================================

test(
  "Decimal price filters preserve decimal amounts",
  () => {
    const result = getSmartResponse(
      customer,

      "Show products below ₱79.99",

      products
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      3
    );

    assert.ok(
      result.products.every(
        product => product.price < 79.99
      )
    );
  }
);

// ============================================
// TEST 9
// ============================================

test(
  "Individual price limit is not a combined budget",
  () => {
    const result = getSmartResponse(
      customer,

      "Show products up to ₱100",

      products
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      4
    );

    assert.equal(
      result.estimated_total,
      284.98
    );

    assert.equal(
      result.budget,
      undefined
    );
  }
);

// ============================================
// TEST 10
// ============================================

test(
  "Explicit budget applies to general product browsing",
  () => {
    const result = getSmartResponse(
      customer,

      "Show available products",

      products,

      100
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      45
    );

    assert.equal(
      result.budget.remaining,
      55
    );
  }
);

// ============================================
// TEST 11
// ============================================

test(
  "Explicit budget applies to category browsing",
  () => {
    const result = getSmartResponse(
      customer,

      "Show available vegetables",

      products,

      100
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      45
    );

    assert.ok(
      result.products.every(
        product =>
          product.category_name ===
          "Vegetables"
      )
    );
  }
);

// ============================================
// TEST 12
// ============================================

test(
  "Fruit budget excludes vegetables",
  () => {
    const result = getSmartResponse(
      customer,

      "Buy fruits within ₱300",

      products
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      1
    );

    assert.equal(
      result.estimated_total,
      120
    );

    assert.equal(
      result.products[0].category_name,
      "Fruits"
    );
  }
);

// ============================================
// TEST 13
// ============================================

test(
  "Archived products are excluded from customer browsing",
  () => {
    const inventory = [
      ...products,

      {
        id: "archived-product",
        name: "Archived Product",
        price: 10,
        unit: "kg",
        stock_quantity: 100,
        minimum_order_quantity: 1,
        category_name: "Vegetables",
        status: "ARCHIVED"
      }
    ];

    const result = getSmartResponse(
      customer,

      "Show available products",

      inventory
    );

    assert.ok(result);

    assert.equal(
      result.products.length,
      5
    );

    assert.ok(
      result.products.every(
        product =>
          product.status !== "ARCHIVED"
      )
    );
  }
);

// ============================================
// TEST 14
// ============================================

test(
  "Out-of-stock products are excluded from budget baskets",
  () => {
    const inventory = [
      ...products,

      {
        id: "unavailable-product",
        name: "Unavailable Product",
        price: 1,
        unit: "kg",
        stock_quantity: 0,
        minimum_order_quantity: 1,
        category_name: "Vegetables",
        status: "ACTIVE"
      }
    ];

    const result = getSmartResponse(
      customer,

      "I have a budget of ₱300",

      inventory
    );

    assert.ok(result);

    assert.equal(
      result.estimated_total,
      284.98
    );

    assert.ok(
      result.products.every(
        product =>
          Number(product.stock_quantity) > 0
      )
    );
  }
);
