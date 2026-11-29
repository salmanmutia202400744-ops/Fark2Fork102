
const { randomUUID } = require("node:crypto");

const database = require("../config/database");

const ApiError = require("../utils/ApiError");

// ============================================
// CONSTANTS
// ============================================

const MAX_POSTGRES_INTEGER = 2147483647;

// ============================================
// ERROR HELPER
// ============================================

function fail(status, code, message) {
  throw new ApiError(
    status,
    code,
    message
  );
}

// ============================================
// MONEY VALIDATION
// ============================================

function toCentavos(value) {
  const amount = Number(value);

  const cents = Math.round(
    amount * 100
  );

  if (
    !Number.isFinite(amount) ||
    amount < 0 ||
    !Number.isSafeInteger(cents) ||
    Math.abs(amount * 100 - cents) > 0.000001
  ) {
    fail(
      409,
      "INVALID_PRODUCT_PRICE",
      "A product has an invalid price."
    );
  }

  return cents;
}

function formatMoney(cents) {
  return (cents / 100).toFixed(2);
}

// ============================================
// CONSOLIDATE CART QUANTITIES
// ============================================

function consolidateCartItems(items) {
  const quantities = new Map();

  for (const item of items) {
    const quantity = Number(
      item.quantity
    );

    if (
      !item.product_id ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0
    ) {
      fail(
        422,
        "INVALID_CART_QUANTITY",
        "A cart item has an invalid quantity."
      );
    }

    const combined =
      (quantities.get(item.product_id) || 0) +
      quantity;

    if (
      !Number.isSafeInteger(combined) ||
      combined > MAX_POSTGRES_INTEGER
    ) {
      fail(
        422,
        "INVALID_CART_QUANTITY",
        "The requested quantity is too large."
      );
    }

    quantities.set(
      item.product_id,
      combined
    );
  }

  return [...quantities.entries()]
    .map(([productId, quantity]) => ({
      product_id: productId,
      quantity
    }))
    .sort((a, b) =>
      a.product_id.localeCompare(
        b.product_id
      )
    );
}

// ============================================
// VALIDATE PRODUCT AND QUANTITY
// ============================================

function validateCheckoutProduct(
  product,
  quantity
) {
  if (
    !product ||
    product.status !== "ACTIVE"
  ) {
    fail(
      409,
      "PRODUCT_NOT_AVAILABLE",
      "A product is no longer available."
    );
  }

  if (
    product.seller_verification_status !==
    "APPROVED"
  ) {
    fail(
      409,
      "SELLER_NOT_AVAILABLE",
      `${product.name} is no longer available for purchase.`
    );
  }

  if (product.is_expired === true) {
    fail(
      409,
      "PRODUCT_EXPIRED",
      `${product.name} has expired.`
    );
  }

  const stock = Number(
    product.stock_quantity
  );

  const minimum = Number(
    product.minimum_order_quantity
  );

  if (
    !Number.isSafeInteger(quantity) ||
    quantity <= 0
  ) {
    fail(
      422,
      "INVALID_CART_QUANTITY",
      "A cart quantity is invalid."
    );
  }

  if (
    !Number.isFinite(minimum) ||
    minimum <= 0
  ) {
    fail(
      409,
      "INVALID_PRODUCT_CONFIGURATION",
      `${product.name} has an invalid minimum order quantity.`
    );
  }

  if (quantity < Math.ceil(minimum)) {
    fail(
      422,
      "MINIMUM_ORDER_QUANTITY",
      `The minimum quantity for ${product.name} is ${Math.ceil(minimum)} ${product.unit}.`
    );
  }

  if (
    !Number.isSafeInteger(stock) ||
    stock < 0
  ) {
    fail(
      409,
      "INVALID_PRODUCT_STOCK",
      `${product.name} has invalid inventory information.`
    );
  }

  if (quantity > stock) {
    fail(
      409,
      "INSUFFICIENT_STOCK",
      `Insufficient stock for ${product.name}. Available stock: ${stock}.`
    );
  }
}

// ============================================
// BUILD VALIDATED ORDER LINES
// ============================================

function buildOrderLines(
  cartItems,
  products
) {
  const productMap = new Map(
    products.map(product => [
      product.id,
      product
    ])
  );

  const items =
    consolidateCartItems(cartItems);

  const lines = [];

  let subtotalCents = 0;

  for (const item of items) {
    const product = productMap.get(
      item.product_id
    );

    validateCheckoutProduct(
      product,
      item.quantity
    );

    const priceCents =
      toCentavos(product.price);

    const lineCents =
      priceCents * item.quantity;

    if (!Number.isSafeInteger(lineCents)) {
      fail(
        422,
        "ORDER_AMOUNT_TOO_LARGE",
        "The order amount is too large."
      );
    }

    subtotalCents += lineCents;

    if (
      !Number.isSafeInteger(subtotalCents)
    ) {
      fail(
        422,
        "ORDER_AMOUNT_TOO_LARGE",
        "The order amount is too large."
      );
    }

    lines.push({
      product,

      quantity: item.quantity,

      priceCents,

      lineCents
    });
  }

  if (subtotalCents <= 0) {
    fail(
      422,
      "INVALID_ORDER_AMOUNT",
      "The order total must be greater than zero."
    );
  }

  return {
    lines,
    subtotalCents
  };
}

// ============================================
// RESERVE PRODUCT STOCK
// ============================================

async function reserveProduct(
  client,
  userId,
  orderId,
  line
) {
  const productId =
    line.product.id;

  const quantity =
    line.quantity;

  const previousQuantity =
    Number(
      line.product.stock_quantity
    );

  const expectedQuantity =
    previousQuantity - quantity;

  // Deduct available inventory exactly once.

  const stockResult =
    await client.query(
      `UPDATE public.products

       SET
           stock_quantity =
             stock_quantity - $1,

           updated_at = NOW()

       WHERE id = $2

         AND stock_quantity >= $1

         AND stock_quantity = $3

         AND status = 'ACTIVE'

       RETURNING stock_quantity`,

      [
        quantity,
        productId,
        previousQuantity
      ]
    );

  if (stockResult.rowCount !== 1) {
    fail(
      409,
      "INVENTORY_CHANGED",
      "Product inventory changed during checkout."
    );
  }

  const newQuantity =
    Number(
      stockResult.rows[0].stock_quantity
    );

  if (
    newQuantity !== expectedQuantity ||
    newQuantity < 0
  ) {
    throw new Error(
      "Inventory deduction verification failed."
    );
  }

  // Create the inventory reservation.

  const reservation =
    await client.query(
      `INSERT INTO public.inventory_reservations (
          order_id,
          product_id,
          quantity,
          status,
          expires_at
       )

       VALUES (
          $1,
          $2,
          $3,
          'ACTIVE',
          NOW() + INTERVAL '30 minutes'
       )

       RETURNING id`,

      [
        orderId,
        productId,
        quantity
      ]
    );

  if (reservation.rowCount !== 1) {
    throw new Error(
      "Inventory reservation creation failed."
    );
  }

  // Record the actual inventory deduction.
  // This must succeed in the same transaction.

  const audit =
    await client.query(
      `INSERT INTO public.inventory_transactions (
          product_id,
          user_id,
          transaction_type,
          quantity,
          previous_quantity,
          new_quantity,
          reference_id,
          notes
       )

       VALUES (
          $1,
          $2,
          'ORDER',
          $3,
          $4,
          $5,
          $6,
          $7
       )

       RETURNING id`,

      [
        productId,

        userId,

        quantity,

        previousQuantity,

        newQuantity,

        orderId,

        "Checkout inventory reservation deduction"
      ]
    );

  if (audit.rowCount !== 1) {
    throw new Error(
      "Inventory deduction audit failed."
    );
  }

  return {
    reservation_id:
      reservation.rows[0].id,

    transaction_id:
      audit.rows[0].id,

    product_id: productId,

    quantity,

    previous_quantity:
      previousQuantity,

    new_quantity:
      newQuantity
  };
}

// ============================================
// CREATE CHECKOUT ORDER
// ============================================

async function createCheckoutOrder(
  userId,
  addressId,
  idempotencyKey
) {
  if (
    !userId ||
    !addressId ||
    !idempotencyKey
  ) {
    fail(
      422,
      "INVALID_CHECKOUT_REQUEST",
      "Customer, delivery address and checkout request key are required."
    );
  }

  return database.withTransaction(
    async client => {

      // Serialize checkout requests
      // belonging to the same customer.

      await client.query(
        `SELECT pg_advisory_xact_lock(
          hashtext($1::text)
        )`,

        [userId]
      );

      // Return existing order for
      // repeated checkout requests.

      const existing =
        await client.query(
          `SELECT
              id,
              order_number,
              total_amount,
              status,
              address_id

           FROM public.orders

           WHERE customer_id = $1

             AND idempotency_key = $2`,

          [
            userId,
            idempotencyKey
          ]
        );

      if (existing.rowCount > 0) {
        const order = existing.rows[0];

        if (
          order.address_id !== addressId
        ) {
          fail(
            409,
            "IDEMPOTENCY_KEY_CONFLICT",
            "This checkout key was already used with another delivery address."
          );
        }

        return {
          id: order.id,

          order_number:
            order.order_number,

          total_amount:
            order.total_amount,

          status:
            order.status,

          already_created: true
        };
      }

      // Validate address ownership.

      const address =
        await client.query(
          `SELECT id

           FROM public.addresses

           WHERE id = $1

             AND user_id = $2

           FOR SHARE`,

          [
            addressId,
            userId
          ]
        );

      if (!address.rowCount) {
        fail(
          404,
          "ADDRESS_NOT_FOUND",
          "Delivery address not found."
        );
      }

      // Lock customer cart.

      const cartResult =
        await client.query(
          `SELECT id

           FROM public.carts

           WHERE user_id = $1

           FOR UPDATE`,

          [userId]
        );

      if (!cartResult.rowCount) {
        fail(
          400,
          "EMPTY_CART",
          "Cart is empty."
        );
      }

      if (cartResult.rowCount !== 1) {
        fail(
          409,
          "CART_REVIEW_REQUIRED",
          "Multiple shopping carts require review."
        );
      }

      const cartId =
        cartResult.rows[0].id;

      // Lock cart contents.

      const cartItems =
        await client.query(
          `SELECT
              product_id,
              quantity

           FROM public.cart_items

           WHERE cart_id = $1

           ORDER BY product_id, id

           FOR UPDATE`,

          [cartId]
        );

      if (!cartItems.rowCount) {
        fail(
          400,
          "EMPTY_CART",
          "Cart is empty."
        );
      }

      const consolidated =
        consolidateCartItems(
          cartItems.rows
        );

      const productIds =
        consolidated.map(
          item => item.product_id
        );

      // Lock product records in
      // deterministic UUID order.

      const productsResult =
        await client.query(
          `SELECT
              p.id,
              p.name,
              p.unit,
              p.price,
              p.stock_quantity,
              p.status,
              p.seller_id,
              p.minimum_order_quantity,
              p.expiry_date,

              s.verification_status
                AS seller_verification_status,

              (
                p.expiry_date IS NOT NULL

                AND p.expiry_date::date <
                  (
                    NOW() AT TIME ZONE
                    'Asia/Manila'
                  )::date
              ) AS is_expired

           FROM public.products p

           JOIN public.seller_profiles s
             ON s.id = p.seller_id

           WHERE p.id = ANY($1::uuid[])

           ORDER BY p.id

           FOR UPDATE OF p

           FOR SHARE OF s`,

          [productIds]
        );

      const {
        lines,
        subtotalCents
      } = buildOrderLines(
        consolidated,

        productsResult.rows
      );

      const subtotal =
        formatMoney(subtotalCents);

      const orderNumber =
        `F2F-${randomUUID()}`;

      // Create parent order.

      const orderResult =
        await client.query(
          `INSERT INTO public.orders (
              order_number,
              customer_id,
              address_id,
              subtotal,
              discount_amount,
              delivery_fee,
              total_amount,
              status,
              idempotency_key
           )

           VALUES (
              $1,
              $2,
              $3,
              $4,
              0,
              0,
              $4,
              'PENDING',
              $5
           )

           RETURNING
              id,
              order_number,
              total_amount,
              status`,

          [
            orderNumber,

            userId,

            addressId,

            subtotal,

            idempotencyKey
          ]
        );

      if (orderResult.rowCount !== 1) {
        throw new Error(
          "Order creation failed."
        );
      }

      const order =
        orderResult.rows[0];

      // Group products by seller.

      const grouped = new Map();

      for (const line of lines) {
        const sellerId =
          line.product.seller_id;

        if (!grouped.has(sellerId)) {
          grouped.set(
            sellerId,
            []
          );
        }

        grouped.get(sellerId)
          .push(line);
      }

      // Create seller orders and order items.

      for (
        const [sellerId, sellerLines]
        of grouped
      ) {
        const sellerCents =
          sellerLines.reduce(
            (sum, line) =>
              sum + line.lineCents,

            0
          );

        const sellerTotal =
          formatMoney(sellerCents);

        const sellerOrderResult =
          await client.query(
            `INSERT INTO public.seller_orders (
                order_id,
                seller_id,
                subtotal,
                delivery_fee,
                total_amount
             )

             VALUES (
                $1,
                $2,
                $3,
                0,
                $3
             )

             RETURNING id`,

            [
              order.id,

              sellerId,

              sellerTotal
            ]
          );

        if (
          sellerOrderResult.rowCount !== 1
        ) {
          throw new Error(
            "Seller order creation failed."
          );
        }

        const sellerOrderId =
          sellerOrderResult.rows[0].id;

        for (const line of sellerLines) {
          const product =
            line.product;

          await client.query(
            `INSERT INTO public.order_items (
                seller_order_id,
                product_id,
                product_name,
                unit,
                quantity,
                unit_price,
                subtotal
             )

             VALUES (
                $1,
                $2,
                $3,
                $4,
                $5,
                $6,
                $7
             )`,

            [
              sellerOrderId,

              product.id,

              product.name,

              product.unit,

              line.quantity,

              formatMoney(
                line.priceCents
              ),

              formatMoney(
                line.lineCents
              )
            ]
          );
        }
      }

      // Deduct inventory, create reservations,
      // and record each inventory transaction.

      for (const line of lines) {
        await reserveProduct(
          client,

          userId,

          order.id,

          line
        );
      }

      // Clear cart only after every
      // order operation has succeeded.

      await client.query(
        `DELETE FROM public.cart_items
         WHERE cart_id = $1`,

        [cartId]
      );

      return {
        ...order,

        already_created: false
      };
    }
  );
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  createCheckoutOrder,

  toCentavos,

  consolidateCartItems,

  validateCheckoutProduct,

  buildOrderLines,

  reserveProduct
};
