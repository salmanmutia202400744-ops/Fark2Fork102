const { z } = require("zod");

const database = require("../config/database");
const ApiError = require("../utils/ApiError");

const {
  toCentavos,
  retrieveMayaPayment,
  validateProviderPayment
} = require("./paymentVerificationService");

const uuidSchema = z.string().uuid();

const TERMINAL_STATUSES = new Map([
  ["PAYMENT_FAILED", "FAILED"],
  ["PAYMENT_EXPIRED", "CANCELLED"],
  ["PAYMENT_CANCELLED", "CANCELLED"]
]);

function fail(status, code, message) {
  throw new ApiError(status, code, message);
}

function requireCondition(condition, message) {
  if (!condition) {
    fail(
      409,
      "PAYMENT_RECOVERY_REVIEW_REQUIRED",
      message
    );
  }
}

// Validate a provider-confirmed unsuccessful payment.
function validateUnsuccessfulPayment(provider, expected) {
  const { checks } = validateProviderPayment(
    provider,
    expected
  );

  const terminal = TERMINAL_STATUSES.has(
    provider?.status
  );

  const unpaid = provider?.isPaid === false;

  return {
    valid:
      checks.payment_id &&
      checks.reference &&
      checks.amount &&
      checks.currency &&
      terminal &&
      unpaid,

    checks: {
      payment_id: checks.payment_id,
      reference: checks.reference,
      amount: checks.amount,
      currency: checks.currency,
      terminal,
      unpaid
    },

    payment_status:
      TERMINAL_STATUSES.get(provider?.status) || null
  };
}

// Confirm recovery from independently retrieved Maya data.
async function recoverOrderPayment(userId, orderId) {
  if (
    !uuidSchema.safeParse(userId).success ||
    !uuidSchema.safeParse(orderId).success
  ) {
    fail(400, "INVALID_ID", "Invalid order or user ID.");
  }

  // Retrieve the saved payment session.
  const saved = await database.query(
    `SELECT
        o.id AS order_id,
        o.total_amount,
        p.id AS payment_id,
        p.provider_session_id

     FROM public.orders o

     JOIN public.payments p
       ON p.order_id = o.id

     JOIN public.maya_payment_attempts a
       ON a.order_id = o.id

     WHERE o.id = $1
       AND o.customer_id = $2
       AND p.payment_method = 'MAYA'
       AND p.provider_session_id IS NOT NULL
       AND a.provider_session_id =
           p.provider_session_id`,
    [orderId, userId]
  );

  requireCondition(
    saved.rowCount === 1,
    "A unique Maya payment session is required."
  );

  const session = saved.rows[0];

  // Never accept payment status directly from the client.
  const provider = await retrieveMayaPayment(
    session.provider_session_id
  );

  const validation = validateUnsuccessfulPayment(
    provider,
    {
      paymentId: session.provider_session_id,
      reference: orderId,
      amount: session.total_amount
    }
  );

  if (!validation.valid) {
    return {
      order_id: orderId,
      recovered: false,
      requires_review: true,
      provider_status: provider.status || "UNKNOWN",
      stock_restored: false,
      ai_used: false
    };
  }

  return database.withTransaction(async client => {
    // Lock parent order first.
    const orders = await client.query(
      `SELECT
          id,
          customer_id,
          status,
          total_amount,
          created_at

       FROM public.orders

       WHERE id = $1
         AND customer_id = $2

       FOR UPDATE`,
      [orderId, userId]
    );

    requireCondition(
      orders.rowCount === 1,
      "Order was not found."
    );

    const order = orders.rows[0];

    // Protect legacy orders with missing stock audit history.
    const cutoff = await client.query(
      `SELECT safe_from
       FROM public.inventory_cleanup_settings
       WHERE id = 1`
    );

    requireCondition(
      cutoff.rowCount === 1 &&
      new Date(order.created_at) >=
        new Date(cutoff.rows[0].safe_from),

      "Legacy order requires manual review."
    );

    // Lock all payment records.
    const payments = await client.query(
      `SELECT
          id,
          amount,
          status,
          payment_method,
          provider_session_id,
          provider_reference,
          paid_at

       FROM public.payments

       WHERE order_id = $1

       ORDER BY id

       FOR UPDATE`,
      [orderId]
    );

    requireCondition(
      payments.rowCount === 1,
      "Multiple or missing payment records."
    );

    const payment = payments.rows[0];

    const attempts = await client.query(
      `SELECT
          id,
          status,
          provider_session_id

       FROM public.maya_payment_attempts

       WHERE order_id = $1

       FOR UPDATE`,
      [orderId]
    );

    requireCondition(
      attempts.rowCount === 1,
      "A unique payment attempt is required."
    );

    const attempt = attempts.rows[0];

    requireCondition(
      payment.id === session.payment_id &&
      payment.payment_method === "MAYA" &&
      payment.provider_session_id ===
        session.provider_session_id &&
      attempt.provider_session_id ===
        session.provider_session_id &&
      toCentavos(payment.amount) ===
        toCentavos(order.total_amount) &&
      payment.paid_at === null &&
      (
        payment.provider_reference === null ||
        payment.provider_reference ===
          session.provider_session_id
      ),

      "Saved payment records are inconsistent."
    );

    // Validate again using locked database values.
    const lockedValidation =
      validateUnsuccessfulPayment(
        provider,
        {
          paymentId: payment.provider_session_id,
          reference: order.id,
          amount: order.total_amount
        }
      );

    requireCondition(
      lockedValidation.valid,
      "Provider payment integrity checks failed."
    );

    // Lock seller orders.
    const sellers = await client.query(
      `SELECT id, status

       FROM public.seller_orders

       WHERE order_id = $1

       ORDER BY id

       FOR UPDATE`,
      [orderId]
    );

    requireCondition(
      sellers.rowCount > 0,
      "Seller orders are missing."
    );

    // Lock all inventory reservations.
    const reservations = await client.query(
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

    requireCondition(
      reservations.rowCount > 0,
      "Inventory reservations are missing."
    );

    // Validate purchased and reserved quantities.
    const purchased = await client.query(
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

    const expected = new Map(
      purchased.rows.map(row => [
        row.product_id,
        Number(row.quantity)
      ])
    );

    requireCondition(
      expected.size > 0 &&
      expected.size === reservations.rowCount &&
      reservations.rows.every(row =>
        Number.isSafeInteger(Number(row.quantity)) &&
        Number(row.quantity) > 0 &&
        expected.get(row.product_id) ===
          Number(row.quantity)
      ),

      "Purchased and reserved quantities do not match."
    );

    // Lock product inventory in deterministic order.
    const productIds = [
      ...new Set(
        reservations.rows.map(row => row.product_id)
      )
    ].sort();

    const products = await client.query(
      `SELECT id, stock_quantity

       FROM public.products

       WHERE id = ANY($1::uuid[])

       ORDER BY id

       FOR UPDATE`,
      [productIds]
    );

    requireCondition(
      products.rowCount === productIds.length,
      "One or more reserved products are missing."
    );

    // Verify actual inventory deductions and restorations.
    const audits = await client.query(
      `SELECT
          product_id,
          transaction_type,
          quantity,
          previous_quantity,
          new_quantity

       FROM public.inventory_transactions

       WHERE reference_id = $1

       ORDER BY product_id, created_at, id`,
      [orderId]
    );

    function auditFor(productId) {
      return audits.rows.filter(
        row => row.product_id === productId
      );
    }

    function hasValidDeduction(reservation) {
      const rows = auditFor(reservation.product_id);

      const deductions = rows.filter(
        row =>
          Number(row.previous_quantity) >
          Number(row.new_quantity)
      );

      return (
        deductions.length === 1 &&
        deductions[0].transaction_type === "ORDER" &&
        Number(deductions[0].quantity) ===
          Number(reservation.quantity) &&
        Number(deductions[0].previous_quantity) -
          Number(deductions[0].new_quantity) ===
          Number(reservation.quantity)
      );
    }

    function restorationsFor(productId) {
      return auditFor(productId).filter(
        row =>
          Number(row.new_quantity) >
          Number(row.previous_quantity)
      );
    }

    requireCondition(
      reservations.rows.every(hasValidDeduction),
      "Original inventory deduction cannot be verified."
    );

    // Idempotent replay after successful recovery.
    if (attempt.status === "RESOLVED_NO_PAYMENT") {
      const consistent =
        order.status === "CANCELLED" &&
        ["FAILED", "CANCELLED"].includes(payment.status) &&
        sellers.rows.every(
          row => row.status === "CANCELLED"
        ) &&
        reservations.rows.every(row => {
          const restorations =
            restorationsFor(row.product_id);

          return (
            row.status === "RELEASED" &&
            restorations.length === 1 &&
            restorations[0].transaction_type ===
              "ADJUSTMENT" &&
            Number(restorations[0].quantity) ===
              Number(row.quantity) &&
            Number(restorations[0].new_quantity) -
              Number(restorations[0].previous_quantity) ===
              Number(row.quantity)
          );
        });

      requireCondition(
        consistent,
        "Previously recovered order is inconsistent."
      );

      return {
        order_id: orderId,
        payment_id: payment.id,
        order_status: order.status,
        payment_status: payment.status,
        provider_status: provider.status,
        recovered: true,
        already_recovered: true,
        stock_restored_again: false,
        ai_used: false
      };
    }

    // Only recover eligible pending orders.
    requireCondition(
      order.status === "PENDING" &&
      payment.status === "PENDING" &&
      attempt.status === "SESSION_CREATED" &&
      sellers.rows.every(
        row => row.status === "PENDING"
      ) &&
      reservations.rows.every(
        row => row.status === "ACTIVE"
      ),

      "Order is not eligible for automatic recovery."
    );

    requireCondition(
      reservations.rows.every(
        row =>
          restorationsFor(row.product_id).length === 0
      ),

      "Reserved inventory may already have been restored."
    );

    // Release reservations exactly once.
    const released = await client.query(
      `UPDATE public.inventory_reservations

       SET status = 'RELEASED',
           updated_at = NOW()

       WHERE order_id = $1
         AND status = 'ACTIVE'

       RETURNING product_id, quantity`,
      [orderId]
    );

    requireCondition(
      released.rowCount === reservations.rowCount,
      "Reservation release count mismatch."
    );

    const stock = new Map(
      products.rows.map(row => [
        row.id,
        Number(row.stock_quantity)
      ])
    );

    for (const item of released.rows) {
      const quantity = Number(item.quantity);
      const previous = stock.get(item.product_id);
      const next = previous + quantity;

      requireCondition(
        Number.isSafeInteger(previous) &&
        previous >= 0 &&
        Number.isSafeInteger(next) &&
        next <= 2147483647,

        "Invalid stock restoration quantity."
      );

      const updated = await client.query(
        `UPDATE public.products

         SET stock_quantity = $2,
             updated_at = NOW()

         WHERE id = $1

         RETURNING id`,
        [item.product_id, next]
      );

      requireCondition(
        updated.rowCount === 1,
        "Product inventory restoration failed."
      );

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
            NULL,
            'ADJUSTMENT',
            $2,
            $3,
            $4,
            $5,
            $6
         )`,
        [
          item.product_id,
          quantity,
          previous,
          next,
          orderId,
          `Inventory restored after verified Maya ${provider.status}.`
        ]
      );

      stock.set(item.product_id, next);
    }

    // Resolve the unsuccessful payment.
    const updatedPayment = await client.query(
      `UPDATE public.payments

       SET status = $2,
           updated_at = NOW()

       WHERE id = $1
         AND status = 'PENDING'

       RETURNING id`,
      [
        payment.id,
        lockedValidation.payment_status
      ]
    );

    requireCondition(
      updatedPayment.rowCount === 1,
      "Payment resolution failed."
    );

    // Cancel seller orders.
    const updatedSellers = await client.query(
      `UPDATE public.seller_orders

       SET status = 'CANCELLED',
           updated_at = NOW()

       WHERE order_id = $1
         AND status = 'PENDING'

       RETURNING id`,
      [orderId]
    );

    requireCondition(
      updatedSellers.rowCount === sellers.rowCount,
      "Seller order cancellation failed."
    );

    // Cancel parent order.
    const updatedOrder = await client.query(
      `UPDATE public.orders

       SET status = 'CANCELLED',
           updated_at = NOW()

       WHERE id = $1
         AND status = 'PENDING'

       RETURNING id`,
      [orderId]
    );

    requireCondition(
      updatedOrder.rowCount === 1,
      "Parent order cancellation failed."
    );

    // Resolve the Maya attempt.
    const updatedAttempt = await client.query(
      `UPDATE public.maya_payment_attempts

       SET status = 'RESOLVED_NO_PAYMENT',
           error_message = $2,
           updated_at = NOW()

       WHERE id = $1
         AND status = 'SESSION_CREATED'

       RETURNING id`,
      [
        attempt.id,
        `Verified provider status: ${provider.status}`
      ]
    );

    requireCondition(
      updatedAttempt.rowCount === 1,
      "Maya attempt resolution failed."
    );

    // Record order status history.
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
          'CANCELLED',
          NULL,
          $2
       )`,
      [
        orderId,
        `Order cancelled after independently verified Maya ${provider.status}.`
      ]
    );

    return {
      order_id: orderId,
      payment_id: payment.id,
      order_status: "CANCELLED",
      payment_status:
        lockedValidation.payment_status,
      provider_status: provider.status,
      recovered: true,
      already_recovered: false,
      reservations_released: released.rowCount,
      seller_orders_cancelled: updatedSellers.rowCount,
      stock_restored: true,
      ai_used: false
    };
  });
}

module.exports = {
  validateUnsuccessfulPayment,
  recoverOrderPayment
};