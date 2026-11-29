
const { z } = require("zod");

const database = require("../config/database");
const ApiError = require("../utils/ApiError");

const MAYA_SANDBOX_API =
  "https://pg-sandbox.paymaya.com";

const uuidSchema = z.string().uuid();

const FULFILLMENT_STATUSES = new Set([
  "CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED"
]);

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
  if (
    !["number", "string"].includes(typeof value)
  ) {
    return null;
  }

  const text = String(value).trim();

  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    return null;
  }

  const [whole, fraction = ""] =
    text.split(".");

  if (
    fraction.length > 2 &&
    /[1-9]/.test(fraction.slice(2))
  ) {
    return null;
  }

  const amount =
    BigInt(whole) * 100n +
    BigInt(
      fraction.padEnd(2, "0").slice(0, 2)
    );

  if (
    amount > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }

  return Number(amount);
}

// ============================================
// PROVIDER PAYMENT VALIDATION
// ============================================

function validateProviderPayment(
  provider,
  expected
) {
  const expectedAmount =
    toCentavos(expected.amount);

  const providerAmount =
    toCentavos(provider?.amount);

  const checks = {
    payment_id:
      provider?.id === expected.paymentId,

    reference:
      provider?.requestReferenceNumber ===
        expected.reference,

    amount:
      expectedAmount !== null &&
      expectedAmount > 0 &&
      providerAmount === expectedAmount,

    currency:
      provider?.currency === "PHP",

    status:
      provider?.status === "PAYMENT_SUCCESS",

    paid:
      provider?.isPaid === true
  };

  return {
    verified:
      Object.values(checks).every(Boolean),

    checks
  };
}

// ============================================
// RETRIEVE MAYA PAYMENT
// ============================================

async function retrieveMayaPayment(paymentId) {
  if (!uuidSchema.safeParse(paymentId).success) {
    fail(
      409,
      "INVALID_PROVIDER_PAYMENT_ID",
      "The saved Maya payment ID is invalid."
    );
  }

  const secretKey =
    process.env.MAYA_SECRET_KEY?.trim();

  if (
    !secretKey ||
    !secretKey.startsWith("sk-")
  ) {
    fail(
      500,
      "MAYA_CONFIGURATION_ERROR",
      "Maya payment verification is not configured."
    );
  }

  const authorization =
    "Basic " +
    Buffer.from(
      `${secretKey}:`
    ).toString("base64");

  let response;
  let payment;

  try {
    response = await fetch(
      MAYA_SANDBOX_API +
        "/payments/v1/payments/" +
        encodeURIComponent(paymentId),

      {
        method: "GET",

        headers: {
          Authorization: authorization,
          Accept: "application/json"
        },

        redirect: "error",

        signal:
          AbortSignal.timeout(15000)
      }
    );

    payment = await response.json();

  } catch (error) {
    fail(
      502,
      "MAYA_RETRIEVAL_FAILED",
      "Unable to retrieve payment information from Maya."
    );
  }

  if (
    !response.ok ||
    !payment ||
    typeof payment !== "object" ||
    Array.isArray(payment)
  ) {
    fail(
      502,
      "MAYA_VERIFICATION_UNAVAILABLE",
      "Maya could not confirm the payment at this time."
    );
  }

  return payment;
}

// ============================================
// FIND CUSTOMER PAYMENT
// ============================================

async function findCustomerPayment(
  userId,
  orderId
) {
  const result = await database.query(
    `SELECT
        o.id AS order_id,
        o.customer_id,
        o.status AS order_status,
        o.total_amount,
        p.id AS payment_id,
        p.amount AS payment_amount,
        p.status AS payment_status,
        p.provider_session_id,
        a.status AS attempt_status,
        a.provider_session_id AS attempt_session_id

     FROM public.orders o

     JOIN public.payments p
       ON p.order_id = o.id

     JOIN public.maya_payment_attempts a
       ON a.order_id = o.id

     WHERE o.id = $1
       AND o.customer_id = $2
       AND p.payment_method = 'MAYA'`,

    [orderId, userId]
  );

  if (!result.rowCount) {
    fail(
      404,
      "PAYMENT_NOT_FOUND",
      "No Maya payment was found for this order."
    );
  }

  if (result.rowCount !== 1) {
    fail(
      409,
      "PAYMENT_REVIEW_REQUIRED",
      "Multiple payment records require manual review."
    );
  }

  return result.rows[0];
}

// ============================================
// CONFIRM PAYMENT ATOMICALLY
// ============================================

async function confirmPayment(
  userId,
  orderId,
  expectedPaymentId,
  provider
) {
  return database.withTransaction(
    async (client) => {

      // Lock the parent order first.
      // This matches checkout, cleanup,
      // cancellation and fulfillment services.

      const orderResult =
        await client.query(
          `SELECT
              id,
              customer_id,
              status,
              total_amount,
              order_number

           FROM public.orders

           WHERE id = $1
             AND customer_id = $2

           FOR UPDATE`,

          [orderId, userId]
        );

      if (!orderResult.rowCount) {
        fail(
          404,
          "ORDER_NOT_FOUND",
          "Order not found."
        );
      }

      const order =
        orderResult.rows[0];

      // Lock all payment records for the order.

      const paymentResult =
        await client.query(
          `SELECT
              id,
              order_id,
              amount,
              status,
              payment_method,
              provider_reference,
              provider_session_id,
              paid_at

           FROM public.payments

           WHERE order_id = $1

           ORDER BY id

           FOR UPDATE`,

          [orderId]
        );

      if (
        paymentResult.rowCount !== 1
      ) {
        fail(
          409,
          "PAYMENT_REVIEW_REQUIRED",
          "The order must have exactly one payment record."
        );
      }

      const payment =
        paymentResult.rows[0];

      if (
        payment.payment_method !== "MAYA" ||

        payment.provider_session_id !==
          expectedPaymentId ||

        toCentavos(payment.amount) !==
          toCentavos(order.total_amount)
      ) {
        fail(
          409,
          "PAYMENT_INTEGRITY_ERROR",
          "The saved payment does not match the order."
        );
      }

      // Lock the checkout attempt.

      const attemptResult =
        await client.query(
          `SELECT
              id,
              status,
              provider_session_id

           FROM public.maya_payment_attempts

           WHERE order_id = $1

           FOR UPDATE`,

          [orderId]
        );

      if (
        attemptResult.rowCount !== 1 ||

        attemptResult.rows[0]
          .provider_session_id !==
          expectedPaymentId
      ) {
        fail(
          409,
          "PAYMENT_ATTEMPT_MISMATCH",
          "The Maya payment attempt does not match."
        );
      }

      const attempt =
        attemptResult.rows[0];

      // Revalidate using locked database values.

      const integrity =
        validateProviderPayment(
          provider,
          {
            paymentId:
              payment.provider_session_id,

            reference:
              order.id,

            amount:
              order.total_amount
          }
        );

      if (!integrity.verified) {
        fail(
          409,
          "PAYMENT_INTEGRITY_ERROR",
          "The payment failed transaction integrity checks."
        );
      }

      // Lock seller orders.

      const sellerOrders =
        await client.query(
          `SELECT id, status
           FROM public.seller_orders
           WHERE order_id = $1
           ORDER BY id
           FOR UPDATE`,

          [orderId]
        );

      if (!sellerOrders.rowCount) {
        fail(
          409,
          "SELLER_ORDER_MISSING",
          "No seller orders exist for this payment."
        );
      }

      // Lock every reservation, not just active ones.

      const reservations =
        await client.query(
          `SELECT
              id,
              product_id,
              quantity,
              status

           FROM public.inventory_reservations

           WHERE order_id = $1

           ORDER BY product_id, id

           FOR UPDATE`,

          [orderId]
        );

      if (!reservations.rowCount) {
        fail(
          409,
          "RESERVATION_REVIEW_REQUIRED",
          "Inventory reservations are missing."
        );
      }

      // Verify that reservation quantities match
      // the purchased order items exactly.

      const purchased =
        await client.query(
          `SELECT
              oi.product_id,
              SUM(oi.quantity) AS quantity

           FROM public.order_items oi

           JOIN public.seller_orders so
             ON so.id = oi.seller_order_id

           WHERE so.order_id = $1

           GROUP BY oi.product_id`,

          [orderId]
        );

      const expectedQuantities =
        new Map();

      for (const item of purchased.rows) {
        const quantity =
          Number(item.quantity);

        if (
          !item.product_id ||
          !Number.isSafeInteger(quantity) ||
          quantity <= 0
        ) {
          fail(
            409,
            "INVALID_ORDER_ITEMS",
            "The purchased quantities require review."
          );
        }

        expectedQuantities.set(
          item.product_id,
          quantity
        );
      }

      const reservedQuantities =
        new Map();

      for (const item of reservations.rows) {
        const quantity =
          Number(item.quantity);

        if (
          !Number.isSafeInteger(quantity) ||
          quantity <= 0
        ) {
          fail(
            409,
            "INVALID_RESERVATION",
            "A reservation quantity is invalid."
          );
        }

        reservedQuantities.set(
          item.product_id,

          (reservedQuantities.get(
            item.product_id
          ) || 0) + quantity
        );
      }

      const quantitiesMatch =
        expectedQuantities.size > 0 &&

        expectedQuantities.size ===
          reservedQuantities.size &&

        [...expectedQuantities].every(
          ([productId, quantity]) =>
            reservedQuantities.get(
              productId
            ) === quantity
        );

      if (!quantitiesMatch) {
        fail(
          409,
          "RESERVATION_QUANTITY_MISMATCH",
          "Reserved inventory does not match purchased products."
        );
      }

      // ========================================
      // IDEMPOTENT PAYMENT REPLAY
      // ========================================

      if (payment.status === "PAID") {
        const consistent =
          FULFILLMENT_STATUSES.has(
            order.status
          ) &&

          attempt.status ===
            "RESOLVED_PAID" &&

          payment.provider_reference ===
            expectedPaymentId &&

          reservations.rows.every(
            row => row.status === "CONFIRMED"
          ) &&

          sellerOrders.rows.every(
            row =>
              FULFILLMENT_STATUSES.has(
                row.status
              )
          );

        if (!consistent) {
          fail(
            409,
            "PAID_ORDER_REVIEW_REQUIRED",
            "The paid order contains inconsistent records."
          );
        }

        return {
          order_id: order.id,
          order_number: order.order_number,
          order_status: order.status,

          payment_id: payment.id,

          provider_payment_id:
            expectedPaymentId,

          payment_status: "PAID",

          provider_status:
            provider.status,

          amount:
            Number(payment.amount),

          currency: "PHP",

          verified: true,

          already_confirmed: true,

          ai_used: false
        };
      }

      // ========================================
      // NEW PAYMENT CONFIRMATION
      // ========================================

      if (
        order.status !== "PENDING" ||

        payment.status !== "PENDING" ||

        attempt.status !== "SESSION_CREATED"
      ) {
        fail(
          409,
          "PAYMENT_STATE_REVIEW_REQUIRED",
          "The order cannot be automatically confirmed."
        );
      }

      if (
        payment.provider_reference !== null &&

        payment.provider_reference !==
          expectedPaymentId
      ) {
        fail(
          409,
          "PROVIDER_REFERENCE_CONFLICT",
          "The payment reference is inconsistent."
        );
      }

      if (
        !sellerOrders.rows.every(
          row => row.status === "PENDING"
        )
      ) {
        fail(
          409,
          "SELLER_ORDER_REVIEW_REQUIRED",
          "A seller order is not pending."
        );
      }

      if (
        !reservations.rows.every(
          row => row.status === "ACTIVE"
        )
      ) {
        fail(
          409,
          "RESERVATION_REVIEW_REQUIRED",
          "Reserved inventory has already been released or modified."
        );
      }

      // Stock was already deducted during checkout.
      // Do not update products.stock_quantity here.

      const confirmedReservations =
        await client.query(
          `UPDATE public.inventory_reservations

           SET
              status = 'CONFIRMED',
              updated_at = NOW()

           WHERE order_id = $1
             AND status = 'ACTIVE'

           RETURNING id`,

          [orderId]
        );

      if (
        confirmedReservations.rowCount !==
          reservations.rowCount
      ) {
        throw new Error(
          "Reservation confirmation count mismatch."
        );
      }

      // Mark payment as paid.

      const confirmedPayment =
        await client.query(
          `UPDATE public.payments

           SET
              status = 'PAID',

              provider_reference = $2,

              paid_at = NOW(),

              updated_at = NOW()

           WHERE id = $1
             AND status = 'PENDING'

           RETURNING id`,

          [
            payment.id,
            expectedPaymentId
          ]
        );

      if (
        confirmedPayment.rowCount !== 1
      ) {
        throw new Error(
          "Payment confirmation failed."
        );
      }

      // Confirm seller orders.

      const confirmedSellers =
        await client.query(
          `UPDATE public.seller_orders

           SET
              status = 'CONFIRMED',
              updated_at = NOW()

           WHERE order_id = $1
             AND status = 'PENDING'

           RETURNING id`,

          [orderId]
        );

      if (
        confirmedSellers.rowCount !==
          sellerOrders.rowCount
      ) {
        throw new Error(
          "Seller order confirmation failed."
        );
      }

      // Confirm the parent order.

      const confirmedOrder =
        await client.query(
          `UPDATE public.orders

           SET
              status = 'CONFIRMED',
              updated_at = NOW()

           WHERE id = $1
             AND status = 'PENDING'

           RETURNING id`,

          [orderId]
        );

      if (
        confirmedOrder.rowCount !== 1
      ) {
        throw new Error(
          "Order confirmation failed."
        );
      }

      // Resolve the Maya payment attempt.

      const resolvedAttempt =
        await client.query(
          `UPDATE public.maya_payment_attempts

           SET
              status = 'RESOLVED_PAID',
              error_message = NULL,
              updated_at = NOW()

           WHERE id = $1
             AND status = 'SESSION_CREATED'

           RETURNING id`,

          [attempt.id]
        );

      if (
        resolvedAttempt.rowCount !== 1
      ) {
        throw new Error(
          "Payment attempt resolution failed."
        );
      }

      // Create order status audit history.

      await client.query(
        `INSERT INTO public.order_status_history (
            order_id,
            old_status,
            new_status,
            changed_by,
            notes
         )

         VALUES (
            $1,
            'PENDING',
            'CONFIRMED',
            NULL,
            $2
         )`,

        [
          orderId,

          "Payment independently verified through Maya Sandbox."
        ]
      );

      return {
        order_id: order.id,

        order_number:
          order.order_number,

        order_status:
          "CONFIRMED",

        payment_id:
          payment.id,

        provider_payment_id:
          expectedPaymentId,

        payment_status:
          "PAID",

        provider_status:
          provider.status,

        amount:
          Number(payment.amount),

        currency: "PHP",

        verified: true,

        already_confirmed: false,

        reservations_confirmed:
          confirmedReservations.rowCount,

        seller_orders_confirmed:
          confirmedSellers.rowCount,

        stock_deducted_again: false,

        ai_used: false
      };
    }
  );
}

// ============================================
// CUSTOMER PAYMENT VERIFICATION
// ============================================

async function verifyOrderPayment(
  userId,
  orderId
) {
  if (
    !uuidSchema.safeParse(userId).success ||

    !uuidSchema.safeParse(orderId).success
  ) {
    fail(
      400,
      "INVALID_ID",
      "A valid order ID is required."
    );
  }

  const saved =
    await findCustomerPayment(
      userId,
      orderId
    );

  if (
    !saved.provider_session_id ||

    saved.provider_session_id !==
      saved.attempt_session_id
  ) {
    fail(
      409,
      "PAYMENT_SESSION_MISMATCH",
      "The saved payment session requires review."
    );
  }

  // Retrieve the provider payment before
  // acquiring database transaction locks.

  const provider =
    await retrieveMayaPayment(
      saved.provider_session_id
    );

  const integrity =
    validateProviderPayment(
      provider,

      {
        paymentId:
          saved.provider_session_id,

        reference:
          orderId,

        amount:
          saved.total_amount
      }
    );

  const checks = integrity.checks;

  // Identity and financial checks must pass
  // even when a payment is not successful.

  if (
    !checks.payment_id ||
    !checks.reference ||
    !checks.amount ||
    !checks.currency
  ) {
    fail(
      409,
      "PAYMENT_INTEGRITY_ERROR",
      "The provider payment does not match the order."
    );
  }

  if (!integrity.verified) {
    return {
      order_id: orderId,

      payment_id:
        saved.payment_id,

      payment_status:
        saved.payment_status,

      provider_status:
        typeof provider.status === "string"
          ? provider.status
          : "UNKNOWN",

      provider_is_paid:
        provider.isPaid === true,

      verified: false,

      requires_review:
        saved.payment_status === "PAID" ||

        provider.status === "PAYMENT_SUCCESS" ||

        provider.isPaid === true ||

        [
          "VOIDED",
          "REFUNDED"
        ].includes(provider.status),

      message:
        "Payment has not passed successful-payment verification. No order or inventory changes were made.",

      ai_used: false
    };
  }

  return confirmPayment(
    userId,

    orderId,

    saved.provider_session_id,

    provider
  );
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  toCentavos,

  validateProviderPayment,

  retrieveMayaPayment,

  verifyOrderPayment
};
