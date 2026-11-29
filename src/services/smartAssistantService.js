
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

function createResponse(reply, products = [], followUp = []) {
  return {
    reply,
    products,
    estimated_total: Number(
      products.reduce(
        (sum, product) => sum + product.subtotal,
        0
      ).toFixed(2)
    ),
    recipe: null,
    restock_suggestions: [],
    follow_up: followUp
  };
}

function productCard(product) {
  const quantity = Math.max(
    1,
    Math.ceil(Number(product.minimum_order_quantity))
  );

  return {
    ...product,
    price: Number(product.price),
    quantity,
    subtotal: Number(
      (Number(product.price) * quantity).toFixed(2)
    )
  };
}

function findNamedProducts(message, products) {
  return products.filter((product) => {
    const name = normalize(product.name);

    const aliases = [
      name,
      name.replace(/^fresh\s+/, ""),
      name.replace(/\s*\([^)]*\)/g, "")
          .replace(/^fresh\s+/, "")
    ];

    const parenthesis = product.name.match(/\(([^)]+)\)/);

    if (parenthesis) {
      aliases.push(normalize(parenthesis[1]));
    }

    return aliases.some((alias) => {
      if (alias.length < 3) return false;

      return (` ${message} `).includes(` ${alias} `);
    });
  });
}

function handleCustomer(message, products) {
  const text = normalize(message);

  // Only intercept simple product inquiries.
  // Complex questions must continue to Gemini.
  const complexRequest =
    /\b(recipe|recipes|cook|cooking|meal|meals|dish|dishes|plan|compare|recommend|suggest|adobo|sinigang|tinola|luto|ulam|why|how many|how much stock should)\b/i;

  if (complexRequest.test(text)) {
    return null;
  }

  // Greetings do not need an AI provider.
  if (/^(hi|hello|hey|good morning|good afternoon|good evening|kumusta|kamusta)$/.test(text)) {
    return createResponse(
      "Hello! Welcome to Farm2Fork. I can help you find fresh products, check prices, plan meals and discover recipes.",
      [],
      [
        "Show available products",
        "Show products below ₱100",
        "Suggest a Filipino recipe"
      ]
    );
  }

  // Direct product availability and price questions.
  const matched = findNamedProducts(text, products);

  const productInquiry =
    /\b(available|availability|price|cost|stock|how much|show|pila|naa|presyo|check)\b/i;

  if (matched.length && productInquiry.test(text)) {
    const cards = matched.slice(0, 10).map(productCard);

    const reply = cards.map((product) =>
      `${product.name} is available for ₱${money(product.price)} per ${product.unit}. Current stock: ${product.stock_quantity} ${product.unit}.`
    ).join("\n\n");

    return createResponse(
      reply + "\n\nDelivery fees are not included.",
      cards,
      [
        "Show other available products",
        "Suggest a recipe using these products"
      ]
    );
  }

  // Products below a specific unit price.
  const priceMatch = text.match(
    /^(?:show\s+(?:me\s+)?|find\s+)?(?:available\s+)?products\s+(below|under|up to|at most)\s*(?:₱|php\s*)?(\d+(?:\.\d+)?)(?:\s*pesos?)?$/
  );

  if (priceMatch) {
    const budget = Number(priceMatch[2]);
    const inclusive = ["up to", "at most"].includes(priceMatch[1]);

    const cards = products
      .filter((product) =>
        inclusive
          ? Number(product.price) <= budget
          : Number(product.price) < budget
      )
      .sort((a, b) => Number(a.price) - Number(b.price))
      .slice(0, 10)
      .map(productCard);

    if (!cards.length) {
      return createResponse(
        `No available products matched your requested price of ₱${money(budget)}.`
      );
    }

    return createResponse(
      `Here are available products priced ${priceMatch[1]} ₱${money(budget)} per selling unit. These are individual product prices, not a combined shopping budget.`,
      cards,
      ["Suggest a meal within my budget"]
    );
  }

  // General marketplace browsing.
  if (/^(?:show\s+(?:me\s+)?|list\s+)?(?:all\s+)?(?:available\s+)?products$/.test(text)) {
    const cards = products.slice(0, 10).map(productCard);

    return createResponse(
      cards.length
        ? `Here are ${cards.length} available products from Farm2Fork.`
        : "There are currently no available products.",
      cards,
      ["Show available vegetables"]
    );
  }

  // Category browsing.
  const categoryMatch = text.match(
    /^(?:show\s+(?:me\s+)?|list\s+)?(?:all\s+)?(?:available\s+)?(vegetables|fruits|rice|herbs)$/
  );

  if (categoryMatch) {
    const category = categoryMatch[1];

    const cards = products
      .filter((product) =>
        normalize(product.category_name) === category
      )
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

function handleSeller(message, products) {
  const text = normalize(message);

  const activeProducts = products.filter(
    (product) => product.status === "ACTIVE"
  );

  // Application-defined low-stock threshold.
  const lowStockThreshold = 10;

  const outOfStock = activeProducts.filter(
    (product) => Number(product.stock_quantity) === 0
  );

  const lowStock = activeProducts.filter(
    (product) =>
      Number(product.stock_quantity) > 0 &&
      Number(product.stock_quantity) <= lowStockThreshold
  );

  if (/^(hi|hello|hey|kumusta|kamusta)$/.test(text)) {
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

  if (/^(show my inventory|check my inventory|inventory summary|show inventory)$/.test(text)) {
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

  if (/^(show low stock products|which products are low stock|low stock)$/.test(text)) {
    const reply = lowStock.length
      ? lowStock.map((product) =>
          `${product.name}: ${product.stock_quantity} ${product.unit} remaining.`
        ).join("\n")
      : "None of your active products are currently below or at the low-stock threshold of 10 selling units.";

    return createResponse(reply);
  }

  if (/^(show out of stock products|which products are out of stock|out of stock)$/.test(text)) {
    const reply = outOfStock.length
      ? outOfStock.map((product) =>
          `${product.name}: Out of stock.`
        ).join("\n")
      : "All your active products currently have stock.";

    return createResponse(reply);
  }

  return null;
}

function getSmartResponse(user, message, products) {
  if (user.role === "CUSTOMER") {
    return handleCustomer(message, products);
  }

  if (user.role === "SELLER") {
    return handleSeller(message, products);
  }

  return null;
}

module.exports = {
  getSmartResponse
};
