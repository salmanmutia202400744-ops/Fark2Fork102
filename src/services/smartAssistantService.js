
const budgetService = require("./budgetService");

// ============================================
// HELPER FUNCTIONS
// ============================================

function normalize(value) {
  return String(value || "")
    .toLowerCase()
    .trim()
    .replace(/[?!.,]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function money(value) {
  return Number(value).toFixed(2);
}

function createResponse(
  reply,
  products = [],
  followUp = []
) {
  const totalCents = products.reduce(
    (sum, product) =>
      sum + Math.round(Number(product.subtotal) * 100),
    0
  );

  return {
    reply,
    products,
    estimated_total: totalCents / 100,
    recipe: null,
    restock_suggestions: [],
    follow_up: followUp
  };
}

function isAvailable(product) {
  const price = Number(product.price);

  const stock = Number(product.stock_quantity);

  const minimum = Math.max(
    1,
    Math.ceil(Number(product.minimum_order_quantity))
  );

  return (
    (!product.status || product.status === "ACTIVE") &&
    Number.isFinite(price) &&
    price >= 0 &&
    Number.isFinite(stock) &&
    Number.isSafeInteger(minimum) &&
    stock >= minimum
  );
}

function productCard(product) {
  const quantity = Math.max(
    1,
    Math.ceil(Number(product.minimum_order_quantity))
  );

  const priceCents = budgetService.toCents(
    product.price
  );

  return {
    ...product,

    price: priceCents / 100,

    quantity,

    subtotal: (priceCents * quantity) / 100
  };
}

function findNamedProducts(message, products) {
  return products.filter((product) => {
    const name = normalize(product.name);

    const aliases = [
      name,

      name.replace(/^fresh\s+/, ""),

      name
        .replace(/\s*\([^)]*\)/g, "")
        .replace(/^fresh\s+/, "")
    ];

    const parenthesis = String(
      product.name || ""
    ).match(/\(([^)]+)\)/);

    if (parenthesis) {
      aliases.push(
        normalize(parenthesis[1])
      );
    }

    return aliases.some((alias) => {
      if (alias.length < 3) {
        return false;
      }

      return (` ${message} `).includes(
        ` ${alias} `
      );
    });
  });
}

// ============================================
// CUSTOMER BUDGET RESPONSE
// ============================================

function createBudgetResponse(
  products,
  requestedBudget
) {
  const basket =
    budgetService.createBudgetBasket(
      products,
      requestedBudget
    );

  const reply = basket.products.length
    ? [
        `Here is a suggested shopping basket within your ₱${money(requestedBudget)} product budget.`,

        `Marketplace subtotal: ₱${money(basket.estimated_total)}.`,

        `Remaining budget: ₱${money(basket.budget.remaining)}.`,

        "Delivery fees are not included.",

        "Nothing has been added to your cart yet."
      ].join("\n\n")
    : [
        "No available products fit your requested budget at their minimum purchasable quantities.",

        `Your budget: ₱${money(requestedBudget)}.`,

        "You may increase your budget or browse other products."
      ].join("\n\n");

  return {
    ...createResponse(
      reply,
      basket.products,
      [
        "Show available products",
        "Suggest a recipe using these products"
      ]
    ),

    budget: basket.budget,

    budget_status: basket.products.length
      ? "WITHIN_PRODUCT_BUDGET"
      : "NO_AFFORDABLE_PRODUCTS"
  };
}

// ============================================
// CUSTOMER ASSISTANT
// ============================================

function handleCustomer(
  message,
  products,
  explicitBudget
) {
  const text = normalize(message);

  const availableProducts = products.filter(
    isAvailable
  );

  // Preserve decimal amounts and commas when
  // interpreting monetary expressions.
  const priceText = String(message || "")
    .toLowerCase()
    .trim()
    .replace(/[?!]+$/g, "")
    .replace(/\.$/, "")
    .replace(/\s+/g, " ")
    .trim();

  // Complex requests continue to Gemini.
  const complexRequest =
    /\b(recipe|recipes|cook|cooking|meal|meals|dish|dishes|plan|compare|recommend|suggest|adobo|sinigang|tinola|luto|ulam|why|how many|how much stock should)\b/i;

  if (complexRequest.test(text)) {
    return null;
  }

  // ==========================================
  // GREETINGS
  // ==========================================

  if (
    /^(hi|hello|hey|good morning|good afternoon|good evening|kumusta|kamusta)$/.test(text)
  ) {
    return createResponse(
      "Hello! Welcome to Farm2Fork. I can help you find fresh products, check prices, shop within your budget, plan meals and discover recipes.",

      [],

      [
        "Show available products",
        "I have a budget of ₱300",
        "Suggest a Filipino recipe"
      ]
    );
  }

  // ==========================================
  // INDIVIDUAL PRODUCT PRICE FILTER
  // ==========================================

  const priceMatch = priceText.match(
    /^(?:show\s+(?:me\s+)?|find\s+)?(?:available\s+)?products\s+(below|under|up to|at most)\s*(?:₱|php\s*|p\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?:\s*pesos?)?$/
  );

  if (priceMatch) {
    const priceLimit = Number(
      priceMatch[2].replace(/,/g, "")
    );

    const inclusive = [
      "up to",
      "at most"
    ].includes(priceMatch[1]);

    const eligibleProducts =
      availableProducts.filter((product) =>
        inclusive
          ? Number(product.price) <= priceLimit
          : Number(product.price) < priceLimit
      );

    // An explicit budget represents a combined
    // product spending limit.
    if (explicitBudget != null) {
      return createBudgetResponse(
        eligibleProducts,
        explicitBudget
      );
    }

    const cards = eligibleProducts
      .sort(
        (a, b) =>
          Number(a.price) - Number(b.price)
      )
      .slice(0, 10)
      .map(productCard);

    return createResponse(
      cards.length
        ? `Here are available products priced ${priceMatch[1]} ₱${money(priceLimit)} per selling unit. These are individual product prices, not a combined shopping budget.`
        : `No available products matched your requested price of ₱${money(priceLimit)}.`,

      cards,

      ["I have a budget of ₱300"]
    );
  }

  // ==========================================
  // STRICT BUDGET SHOPPING
  // ==========================================

  const requestedBudget =
    explicitBudget ??
    budgetService.extractBudget(message);

  const simpleBudgetRequest =
    /^(?:i have (?:a )?budget|i have|my budget|budget|what can i buy with|buy vegetables within|buy fruits within|show products within|show me products within|naa koy|mayroon akong)\b/i;

  if (
    requestedBudget !== null &&
    simpleBudgetRequest.test(text)
  ) {
    let eligibleProducts =
      availableProducts;

    const wantsVegetables =
      /\bvegetables\b/i.test(text);

    const wantsFruits =
      /\bfruits\b/i.test(text);

    if (
      wantsVegetables ||
      wantsFruits
    ) {
      eligibleProducts =
        availableProducts.filter((product) => {
          const category = normalize(
            product.category_name
          );

          return (
            (wantsVegetables &&
              category === "vegetables") ||
            (wantsFruits &&
              category === "fruits")
          );
        });
    }

    return createBudgetResponse(
      eligibleProducts,
      requestedBudget
    );
  }

  // ==========================================
  // DIRECT PRODUCT PRICE AND STOCK
  // ==========================================

  const matched = findNamedProducts(
    text,
    availableProducts
  );

  const productInquiry =
    /\b(available|availability|price|cost|stock|how much|show|pila|naa|presyo|check)\b/i;

  if (
    matched.length &&
    productInquiry.test(text)
  ) {
    if (requestedBudget !== null) {
      return createBudgetResponse(
        matched,
        requestedBudget
      );
    }

    const cards = matched
      .slice(0, 10)
      .map(productCard);

    const reply = cards.map((product) =>
      `${product.name} is available for ₱${money(product.price)} per ${product.unit}. Current stock: ${product.stock_quantity} ${product.unit}.`
    ).join("\n\n");

    return createResponse(
      reply +
        "\n\nDelivery fees are not included.",

      cards,

      [
        "Show available products",
        "Suggest a recipe using these products"
      ]
    );
  }

  // ==========================================
  // GENERAL MARKETPLACE BROWSING
  // ==========================================

  if (
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:all\s+)?(?:available\s+)?products$/.test(text)
  ) {
    if (requestedBudget !== null) {
      return createBudgetResponse(
        availableProducts,
        requestedBudget
      );
    }

    const cards = availableProducts
      .slice(0, 10)
      .map(productCard);

    return createResponse(
      cards.length
        ? `Here are ${cards.length} available products from Farm2Fork.`
        : "There are currently no available products.",

      cards,

      [
        "Show available vegetables",
        "I have a budget of ₱300"
      ]
    );
  }

  // ==========================================
  // CATEGORY BROWSING
  // ==========================================

  const categoryMatch = text.match(
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:all\s+)?(?:available\s+)?(vegetables|fruits|rice|herbs)$/
  );

  if (categoryMatch) {
    const category = categoryMatch[1];

    const eligibleProducts =
      availableProducts.filter(
        (product) =>
          normalize(
            product.category_name
          ) === category
      );

    if (requestedBudget !== null) {
      return createBudgetResponse(
        eligibleProducts,
        requestedBudget
      );
    }

    const cards = eligibleProducts
      .slice(0, 10)
      .map(productCard);

    return createResponse(
      cards.length
        ? `Here are the available products under ${category}.`
        : `No available products are currently listed under ${category}.`,

      cards,

      ["Suggest a recipe"]
    );
  }

  // Unrecognized requests continue to Gemini.
  return null;
}

// ============================================
// SELLER ASSISTANT
// ============================================

function handleSeller(message, products) {
  const text = normalize(message);

  const activeProducts = products.filter(
    (product) =>
      product.status === "ACTIVE"
  );

  const lowStockThreshold = 10;

  const outOfStock = activeProducts.filter(
    (product) =>
      Number(product.stock_quantity) === 0
  );

  const lowStock = activeProducts.filter(
    (product) =>
      Number(product.stock_quantity) > 0 &&
      Number(product.stock_quantity) <=
        lowStockThreshold
  );

  // Seller greeting
  if (
    /^(hi|hello|hey|good morning|good afternoon|good evening|kumusta|kamusta)$/.test(text)
  ) {
    return createResponse(
      "Welcome to your Farm2Fork Farm Assistant. I can help you monitor inventory, identify low-stock products and provide farming recommendations.",

      [],

      [
        "Show my inventory",
        "Show low stock products",
        "Show out of stock products"
      ]
    );
  }

  // Inventory summary
  if (
    /^(show my inventory|check my inventory|inventory summary|show inventory)$/.test(text)
  ) {
    const value = activeProducts.reduce(
      (sum, product) =>
        sum +
        Number(product.price) *
        Number(product.stock_quantity),

      0
    );

    return createResponse(
      [
        "Here is your current active inventory summary:",

        `Active products: ${activeProducts.length}`,

        `Out of stock: ${outOfStock.length}`,

        `Low stock: ${lowStock.length}`,

        `Estimated retail inventory value: ₱${money(value)}`,

        "",

        "Inventory value is not sales revenue."
      ].join("\n"),

      [],

      [
        "Show low stock products",
        "Show out of stock products"
      ]
    );
  }

  // Low-stock monitoring
  if (
    /^(show low stock products|which products are low stock|low stock)$/.test(text)
  ) {
    const reply = lowStock.length
      ? lowStock.map((product) =>
          `${product.name}: ${product.stock_quantity} ${product.unit} remaining.`
        ).join("\n")
      : "None of your active products are currently below or at the low-stock threshold of 10 selling units.";

    return createResponse(reply);
  }

  // Out-of-stock monitoring
  if (
    /^(show out of stock products|which products are out of stock|out of stock)$/.test(text)
  ) {
    const reply = outOfStock.length
      ? outOfStock.map((product) =>
          `${product.name}: Out of stock.`
        ).join("\n")
      : "No active products are currently out of stock.";

    return createResponse(reply);
  }

  return null;
}

// ============================================
// MAIN SMART REQUEST ROUTER
// ============================================

function getSmartResponse(
  user,
  message,
  products,
  explicitBudget
) {
  if (user.role === "CUSTOMER") {
    return handleCustomer(
      message,
      products,
      explicitBudget
    );
  }

  if (user.role === "SELLER") {
    return handleSeller(
      message,
      products
    );
  }

  return null;
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  getSmartResponse
};
