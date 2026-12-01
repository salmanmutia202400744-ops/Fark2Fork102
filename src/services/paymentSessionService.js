const database = require("../config/database");
const ApiError = require("../utils/ApiError");
const verification = require("./paymentVerificationService");
const recovery = require("./paymentRecoveryService");

const payableStatus = "PENDING_TOKEN";
const processingStatuses = new Set([
  "PENDING_PAYMENT", "FOR_AUTHENTICATION", "AUTHENTICATING", "AUTH_SUCCESS",
  "PAYMENT_PROCESSING", "AUTHORIZED", "CAPTURED"
]);
const terminalStates = new Map([
  ["PAYMENT_EXPIRED", "EXPIRED"],
  ["PAYMENT_CANCELLED", "CANCELLED"],
  ["PAYMENT_FAILED", "FAILED"]
]);

function trustedCheckoutUrl(value) {
  try {
    const url = new URL(value);
    const hosts = process.env.MAYA_ENV === "production"
      ? ["https://payments.maya.ph", "https://payments.paymaya.com"]
      : ["https://payments-web-sandbox.paymaya.com", "https://payments-web-sandbox.maya.ph"];
    return hosts.includes(url.origin) && !url.username && !url.password;
  } catch {
    return false;
  }
}

async function loadPaymentSession(client, userId, orderId) {
  // Every payment path takes the same order lock before reading or claiming a session.
  const result = await client.query(
    `SELECT id, order_number, total_amount, status
     FROM public.orders WHERE id = $1 AND customer_id = $2 FOR UPDATE`,
    [orderId, userId]
  );
  const order = result.rows[0];
  if (!order) throw new ApiError(404, "ORDER_NOT_FOUND", "Order not found.");

  const payments = await client.query(
    `SELECT id, order_id, payment_method, amount, status, provider_session_id, checkout_url, expires_at,
            COALESCE(expires_at > NOW() + INTERVAL '2 minutes', false) AS link_current
     FROM public.payments WHERE order_id = $1 LIMIT 2`,
    [orderId]
  );
  const attempts = await client.query(
    `SELECT id, status, provider_session_id,
            updated_at > NOW() - INTERVAL '2 minutes' AS in_flight
     FROM public.maya_payment_attempts WHERE order_id = $1 LIMIT 2`,
    [orderId]
  );
  const { rows: [reservations] } = await client.query(
    `SELECT COUNT(*)::integer AS total,
            COUNT(*) FILTER (
              WHERE status = 'ACTIVE' AND expires_at > NOW() + INTERVAL '2 minutes'
            )::integer AS available
     FROM public.inventory_reservations WHERE order_id = $1`,
    [orderId]
  );
  return {
    order, payments: payments.rows, attempts: attempts.rows,
    stockReserved: reservations.total > 0 && reservations.total === reservations.available
  };
}

function paymentState(order, state, extra = {}) {
  return {
    order_id: order.id,
    order_number: order.order_number,
    order_status: order.status,
    state,
    ...extra
  };
}

function localPaymentState({ order, payments, attempts, stockReserved }) {
  if (payments.length > 1 || attempts.length > 1) return "REVIEW_REQUIRED";
  if (payments.length) return null;
  if (attempts.length) {
    return attempts[0].status === "STARTED" && attempts[0].in_flight
      ? "AWAITING_CONFIRMATION"
      : "REVIEW_REQUIRED";
  }
  if (order.status === "CANCELLED") return "CANCELLED";
  if (order.status !== "PENDING") return "REVIEW_REQUIRED";
  return stockReserved ? "NOT_STARTED" : "RESERVATION_UNAVAILABLE";
}

function matchesSession({ order, payments: [payment], attempts: [attempt] }) {
  const amount = verification.toCentavos(order.total_amount);
  return payment?.payment_method === "MAYA" &&
    Boolean(payment.provider_session_id) && payment.provider_session_id === attempt?.provider_session_id &&
    amount > 0 && amount === verification.toCentavos(payment.amount);
}

function payable({ order, payments: [payment], attempts: [attempt], stockReserved }) {
  return order.status === "PENDING" && payment.status === "PENDING" &&
    attempt.status === "SESSION_CREATED" && stockReserved && payment.link_current &&
    trustedCheckoutUrl(payment.checkout_url);
}

function payableDetails(order, payment) {
  const { id, order_id, payment_method, amount, status, provider_session_id, checkout_url, expires_at } = payment;
  return paymentState(order, "PAYABLE", {
    id, order_id, payment_method, amount, status, provider_session_id, checkout_url, expires_at
  });
}

async function resolvePaymentSession(userId, snapshot) {
  const { order, payments: [payment] } = snapshot;
  const local = localPaymentState(snapshot);
  if (local) return paymentState(order, local);
  if (!matchesSession(snapshot)) return paymentState(order, "REVIEW_REQUIRED");

  try {
    const provider = await verification.retrieveMayaPayment(payment.provider_session_id);
    const expected = { paymentId: payment.provider_session_id, reference: order.id, amount: order.total_amount };
    const { verified, checks } = verification.validateProviderPayment(provider, expected);
    const info = { provider_status: typeof provider.status === "string" ? provider.status : "UNKNOWN" };
    if (!checks.payment_id || !checks.reference || !checks.amount || !checks.currency) {
      return paymentState(order, "REVIEW_REQUIRED", info);
    }

    if (verified) {
      // Keep the existing locked confirmation and audit history as the only paid transition.
      const result = await verification.verifyOrderPayment(userId, order.id);
      return result.verified
        ? paymentState(order, "PAID", { ...info, order_status: result.order_status, amount: result.amount, verified: true })
        : paymentState(order, "REVIEW_REQUIRED", info);
    }

    const terminal = terminalStates.get(provider.status);
    if (terminal && provider.isPaid === false) {
      // Recovery reconfirms terminal status and commits stock release once, under the existing locks.
      const result = await recovery.recoverOrderPayment(userId, order.id);
      return result.recovered && result.order_status === "CANCELLED"
        ? paymentState(order, terminalStates.get(result.provider_status) || terminal, {
            provider_status: result.provider_status, order_status: "CANCELLED", can_reorder: true
          })
        : paymentState(order, "REVIEW_REQUIRED", info);
    }

    if (provider.isPaid === true || payment.status !== "PENDING" || order.status !== "PENDING" ||
        snapshot.attempts[0].status !== "SESSION_CREATED") return paymentState(order, "REVIEW_REQUIRED", info);

    if (provider.status === payableStatus && provider.isPaid === false && payable(snapshot)) {
      // Recheck local state after the provider call. A job may have settled the order in the meantime.
      const current = await database.withTransaction(client => loadPaymentSession(client, userId, order.id));
      if (!localPaymentState(current) && matchesSession(current) && payable(current) &&
          current.payments[0].id === payment.id &&
          current.payments[0].provider_session_id === payment.provider_session_id) {
        return payableDetails(current.order, current.payments[0]);
      }
    }

    if ((provider.status === payableStatus || processingStatuses.has(provider.status)) &&
        provider.isPaid === false) return paymentState(order, "AWAITING_CONFIRMATION", info);

    return paymentState(order, "REVIEW_REQUIRED", info);
  } catch (error) {
    if (["MAYA_RETRIEVAL_FAILED", "MAYA_VERIFICATION_UNAVAILABLE", "MAYA_CONFIGURATION_ERROR"].includes(error.code)) {
      throw new ApiError(503, "PAYMENT_PROVIDER_UNAVAILABLE", "Payment status is temporarily unavailable. Your order is saved.");
    }
    if (error.status === 409 && /PAYMENT|RESERVATION|PROVIDER/.test(error.code || "")) {
      return paymentState(order, "REVIEW_REQUIRED");
    }
    throw error;
  }
}

async function getPaymentSession(userId, orderId) {
  const snapshot = await database.withTransaction(client => loadPaymentSession(client, userId, orderId));
  return resolvePaymentSession(userId, snapshot);
}

module.exports = {
  getPaymentSession, loadPaymentSession, localPaymentState, resolvePaymentSession, payableDetails, trustedCheckoutUrl
};
