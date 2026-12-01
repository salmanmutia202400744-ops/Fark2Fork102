const { pool, withTransaction } = require("../config/database");
const { createMayaCheckout } = require("./mayaService");
const { z } = require("zod");
const ApiError = require("../utils/ApiError");
const {
  loadPaymentSession, localPaymentState, resolvePaymentSession, payableDetails, trustedCheckoutUrl
} = require("./paymentSessionService");

async function startMayaPayment(userId, orderId) {
  const { snapshot, claimed } = await withTransaction(async client => {
    const snapshot = await loadPaymentSession(client, userId, orderId);
    if (localPaymentState(snapshot) !== "NOT_STARTED") return { snapshot, claimed: false };

    // Commit the claim before the external request. A retry must never send another Create Checkout.
    await client.query(
      `INSERT INTO public.maya_payment_attempts (order_id, status) VALUES ($1, 'STARTED')`,
      [orderId]
    );
    return { snapshot, claimed: true };
  });
  if (!claimed) {
    const state = await resolvePaymentSession(userId, snapshot);
    if (state.state === "PAYABLE") return { ...state, resumed: true };
    throw new ApiError(409, "PAYMENT_ACTION_REQUIRED", "Review the payment status for this order.", state);
  }

  const order = snapshot.order;
  let checkout;
  try {
    checkout = await createMayaCheckout(order);
    if (!z.string().uuid().safeParse(checkout?.checkoutId).success || !trustedCheckoutUrl(checkout?.redirectUrl)) {
      throw new Error("Invalid Maya checkout response");
    }
  } catch {
    // Maya might have created a session despite a lost or invalid reply.
    await pool.query(
      `UPDATE public.maya_payment_attempts
       SET status = 'UNKNOWN', error_message = 'Maya checkout outcome unavailable', updated_at = NOW()
       WHERE order_id = $1 AND status = 'STARTED'`,
      [orderId]
    ).catch(error => console.error("Failed to record Maya checkout uncertainty", error.code || error.name));
    throw new ApiError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "Maya is temporarily unavailable. Your order is saved.");
  }

  // A persistence failure leaves STARTED in place. It does not allow a second provider request.
  return withTransaction(async client => {
    const current = await loadPaymentSession(client, userId, orderId);
    if (current.order.status !== "PENDING" || current.payments.length ||
        current.attempts.length !== 1 || current.attempts[0].status !== "STARTED") {
      throw new ApiError(409, "PAYMENT_REVIEW_REQUIRED", "The payment session requires review.");
    }
    const { rows: [payment] } = await client.query(
      `INSERT INTO public.payments (
           order_id, payment_method, amount, status, provider_session_id, checkout_url, expires_at
       ) VALUES ($1, 'MAYA', $2, 'PENDING', $3, $4, NOW() + INTERVAL '1 hour')
       RETURNING id, order_id, payment_method, amount, status, provider_session_id, checkout_url, expires_at`,
      [orderId, order.total_amount, checkout.checkoutId, checkout.redirectUrl]
    );
    const attempt = await client.query(
      `UPDATE public.maya_payment_attempts
       SET status = 'SESSION_CREATED', provider_session_id = $2, updated_at = NOW()
       WHERE id = $1 AND status = 'STARTED'`,
      [current.attempts[0].id, checkout.checkoutId]
    );
    if (attempt.rowCount !== 1) throw new ApiError(409, "PAYMENT_REVIEW_REQUIRED", "The payment session requires review.");

    // Persist the provider identity even if the reservation aged during the network request.
    if (!current.stockReserved) return { order_id: order.id, order_number: order.order_number, order_status: order.status, state: "AWAITING_CONFIRMATION" };
    return { ...payableDetails(order, payment), resumed: false };
  }).then(state => {
    if (state.state === "PAYABLE") return state;
    throw new ApiError(409, "PAYMENT_ACTION_REQUIRED", "Review the payment status for this order.", state);
  });
}

module.exports = { startMayaPayment };
