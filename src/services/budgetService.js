
const ApiError = require("../utils/ApiError");

const MAX_BUDGET = 1000000;

function toCents(amount) {
  const value = Number(amount);

  if (
    !Number.isFinite(value) ||
    value < 0
  ) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "A valid monetary amount is required."
    );
  }

  const cents = Math.round(value * 100);

  if (!Number.isSafeInteger(cents)) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "The monetary amount is too large."
    );
  }

  return cents;
}

function validateBudget(budget) {
  const value = Number(budget);

  if (
    !Number.isFinite(value) ||
    value < 0.01 ||
    value > MAX_BUDGET
  ) {
    throw new ApiError(
      422,
      "INVALID_BUDGET",
      "Budget must be between PHP 0.01 and PHP 1,000,000."
    );
  }

  return toCents(value);
}

// Recognize common English and Filipino
// budget expressions without calling Gemini.
function extractBudget(message) {
  const text = String(message || "");

  const amount =
    "(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)(?![\\d.,])";

  const currency =
    "(?:₱|PHP\\s*|P\\s*)?";

  const patterns = [
    new RegExp(
      "\\b(?:budget(?:\\s+of|\\s+is)?|within|spend(?:\\s+up\\s+to)?|maximum\\s+budget|no\\s+more\\s+than|up\\s+to)\\s*[:=]?\\s*" +
      currency + amount,
      "i"
    ),

    new RegExp(
      "\\b(?:i\\s+have|what\\s+can\\s+i\\s+buy\\s+with|buy\\s+with|naa\\s+koy|mayroon\\s+akong)\\s*" +
      currency + amount +
      "(?:\\s*pesos?)?",
      "i"
    ),

    new RegExp(
      "(?:₱|PHP\\s*)" +
      amount +
      "\\s+budget\\b",
      "i"
    )
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match) {
      return Number(
        match[1].replace(/,/g, "")
      );
    }
  }

  return null;
}

function getBudgetSummary(
  budgetCents,
  subtotalCents
) {
  return {
    amount: budgetCents / 100,

    product_subtotal: subtotalCents / 100,

    remaining: Math.max(
      0,
      budgetCents - subtotalCents
    ) / 100,

    within_budget:
      subtotalCents <= budgetCents,

    currency: "PHP",

    includes_delivery: false,

    scope: "RECOMMENDED_PRODUCTS_ONLY"
  };
}

// Select one minimum purchasable quantity
// of each affordable product, cheapest first.
function createBudgetBasket(
  products,
  budget
) {
  const budgetCents = validateBudget(budget);

  let totalCents = 0;

  const selected = [];

  const usedIds = new Set();

  const candidates = products
    .map((product) => {
      const price = Number(product.price);

      const quantity = Math.max(
        1,
        Math.ceil(
          Number(product.minimum_order_quantity)
        )
      );

      const stock = Number(
        product.stock_quantity
      );

      if (
        !product.id ||
        (product.status &&
          product.status !== "ACTIVE") ||
        !Number.isFinite(price) ||
        price < 0 ||
        !Number.isSafeInteger(quantity) ||
        !Number.isFinite(stock) ||
        stock < quantity
      ) {
        return null;
      }

      return {
        product,
        priceCents: toCents(price),
        quantity
      };
    })
    .filter(Boolean)
    .sort((a, b) =>
      (
        a.priceCents * a.quantity -
        b.priceCents * b.quantity
      ) ||
      String(a.product.id).localeCompare(
        String(b.product.id)
      )
    );

  for (const candidate of candidates) {
    if (selected.length >= 20) {
      break;
    }

    if (
      usedIds.has(candidate.product.id)
    ) {
      continue;
    }

    const lineCents =
      candidate.priceCents *
      candidate.quantity;

    if (
      totalCents + lineCents >
      budgetCents
    ) {
      continue;
    }

    totalCents += lineCents;

    usedIds.add(candidate.product.id);

    selected.push({
      ...candidate.product,

      price: candidate.priceCents / 100,

      quantity: candidate.quantity,

      subtotal: lineCents / 100
    });
  }

  return {
    products: selected,

    estimated_total: totalCents / 100,

    budget: getBudgetSummary(
      budgetCents,
      totalCents
    )
  };
}

// Validate a Gemini-generated product basket.
// Prices always come from the supplied catalog,
// never from model-generated monetary values.
function validateRecommendations(
  recommendations,
  availableProducts,
  budget
) {
  const budgetCents = validateBudget(budget);

  const catalog = new Map(
    availableProducts.map((product) => [
      product.id,
      product
    ])
  );

  const products = [];

  const rejected = [];

  const usedIds = new Set();

  let subtotalCents = 0;

  for (const item of recommendations) {
    const product = catalog.get(
      item.product_id || item.id
    );

    if (
      !product ||
      usedIds.has(product.id)
    ) {
      rejected.push({
        product_id:
          item.product_id || item.id,

        reason: "INVALID_OR_DUPLICATE_PRODUCT"
      });

      continue;
    }

    const quantity = Number(item.quantity);

    const minimum = Math.max(
      1,
      Math.ceil(
        Number(
          product.minimum_order_quantity
        )
      )
    );

    const stock = Number(
      product.stock_quantity
    );

    const price = Number(product.price);

    if (
      (product.status &&
        product.status !== "ACTIVE") ||
      !Number.isSafeInteger(quantity) ||
      !Number.isSafeInteger(minimum) ||
      quantity < minimum ||
      quantity > 10000 ||
      !Number.isFinite(stock) ||
      quantity > stock ||
      !Number.isFinite(price) ||
      price < 0
    ) {
      rejected.push({
        product_id: product.id,

        reason: "INVALID_QUANTITY_OR_STOCK"
      });

      continue;
    }

    usedIds.add(product.id);

    const priceCents = toCents(price);

    const lineCents =
      priceCents * quantity;

    subtotalCents += lineCents;

    products.push({
      ...product,

      price: priceCents / 100,

      quantity,

      subtotal: lineCents / 100
    });
  }

  // Do not silently remove required ingredients
  // from an AI-generated meal to force it under
  // the customer's budget.
  if (subtotalCents > budgetCents) {
    return {
      accepted: false,

      products: [],

      estimated_total: 0,

      proposed_total: subtotalCents / 100,

      exceeded_by:
        (subtotalCents - budgetCents) / 100,

      budget: getBudgetSummary(
        budgetCents,
        subtotalCents
      ),

      rejected
    };
  }

  return {
    accepted: true,

    products,

    estimated_total:
      subtotalCents / 100,

    proposed_total:
      subtotalCents / 100,

    exceeded_by: 0,

    budget: getBudgetSummary(
      budgetCents,
      subtotalCents
    ),

    rejected
  };
}

module.exports = {
  toCents,
  validateBudget,
  extractBudget,
  getBudgetSummary,
  createBudgetBasket,
  validateRecommendations
};
