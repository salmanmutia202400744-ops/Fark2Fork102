
const test = require("node:test");
const assert = require("node:assert/strict");

const {
  getSmartResponse
} = require("../src/services/smartAssistantService");

const customer = {
  id: "test-customer",
  role: "CUSTOMER"
};

const seller = {
  id: "test-seller",
  role: "SELLER"
};

// Mock data for testing only.
// These tests do not modify Supabase.
const products = [
  {
    id: "de35c62b-0942-4279-9b41-9f3cc11b5dea",
    name: "Fresh Ampalaya",
    price: 90,
    unit: "kg",
    stock_quantity: 20,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "29d7e51f-4777-4d69-9440-ec7ffebc2b12",
    name: "Fresh Pechay",
    price: 45,
    unit: "Bundle",
    stock_quantity: 14,
    minimum_order_quantity: 1,
    category_name: "Vegetables",
    status: "ACTIVE"
  },
  {
    id: "485aca3c-dced-4778-a10d-4ad514f4c7b1",
    name: "Fresh Mango",
    price: 120,
    unit: "kg",
    stock_quantity: 41,
    minimum_order_quantity: 1,
    category_name: "Fruits",
    status: "ACTIVE"
  }
];

test("Customer greeting does not require Gemini", () => {
  const result = getSmartResponse(
    customer,
    "Hello!",
    products
  );

  assert.ok(result);
  assert.ok(result.reply.includes("Farm2Fork"));
  assert.equal(result.products.length, 0);
});

test("Customer can browse available products", () => {
  const result = getSmartResponse(
    customer,
    "Show available products",
    products
  );

  assert.ok(result);
  assert.equal(result.products.length, 3);
  assert.equal(result.estimated_total, 255);
});

test("Customer can check actual price and stock", () => {
  const result = getSmartResponse(
    customer,
    "Is Fresh Ampalaya available now?",
    products
  );

  assert.ok(result);
  assert.equal(result.products.length, 1);
  assert.equal(result.products[0].price, 90);
  assert.equal(result.products[0].stock_quantity, 20);
  assert.equal(result.estimated_total, 90);
});

test("Customer can browse vegetables", () => {
  const result = getSmartResponse(
    customer,
    "Show available vegetables",
    products
  );

  assert.ok(result);
  assert.equal(result.products.length, 2);

  assert.ok(
    result.products.every(
      product => product.category_name === "Vegetables"
    )
  );
});

test("Customer can find products below 100 pesos", () => {
  const result = getSmartResponse(
    customer,
    "Show products below ₱100",
    products
  );

  assert.ok(result);
  assert.equal(result.products.length, 2);

  assert.ok(
    result.products.every(
      product => product.price < 100
    )
  );
});

test("Unavailable price range returns empty products", () => {
  const result = getSmartResponse(
    customer,
    "Show products below ₱10",
    products
  );

  assert.ok(result);
  assert.equal(result.products.length, 0);
  assert.equal(result.estimated_total, 0);
});

test("Recipe requests are routed to Gemini", () => {
  const result = getSmartResponse(
    customer,
    "Suggest a recipe using fresh ampalaya",
    products
  );

  assert.equal(result, null);
});

test("Complex budget meal requests are routed to Gemini", () => {
  const result = getSmartResponse(
    customer,
    "Suggest a meal for four people with a budget of 300 pesos",
    products
  );

  assert.equal(result, null);
});

test("Seller can view inventory summary", () => {
  const result = getSmartResponse(
    seller,
    "Show my inventory",
    products
  );

  assert.ok(result);
  assert.ok(result.reply.includes("Active products: 3"));
  assert.ok(result.reply.includes("7350.00"));
});

test("Seller can monitor low-stock products", () => {
  const inventory = [
    ...products,
    {
      name: "Fresh Tomato",
      stock_quantity: 5,
      price: 80,
      unit: "kg",
      status: "ACTIVE"
    }
  ];

  const result = getSmartResponse(
    seller,
    "Show low stock products",
    inventory
  );

  assert.ok(result);
  assert.ok(result.reply.includes("Fresh Tomato"));
});

test("Seller can identify out-of-stock products", () => {
  const inventory = [
    ...products,
    {
      name: "Fresh Carrots",
      stock_quantity: 0,
      price: 60,
      unit: "kg",
      status: "ACTIVE"
    }
  ];

  const result = getSmartResponse(
    seller,
    "Show out of stock products",
    inventory
  );

  assert.ok(result);
  assert.ok(result.reply.includes("Fresh Carrots"));
});

test("Complex farming advice is routed to Gemini", () => {
  const result = getSmartResponse(
    seller,
    "Suggest ways to improve vegetable shelf life",
    products
  );

  assert.equal(result, null);
});

test("Unsupported user roles cannot use smart routing", () => {
  const result = getSmartResponse(
    { role: "ADMIN" },
    "Show available products",
    products
  );

  assert.equal(result, null);
});
