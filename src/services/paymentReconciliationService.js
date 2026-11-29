
const database = require("../config/database");

const {
  verifyOrderPayment
} = require("./paymentVerificationService");

// ============================================
// FIND PENDING MAYA PAYMENTS
// ============================================

async function findPendingPayments(limit = 10) {
  const safeLimit = Number.isSafeInteger(limit)
    ? Math.min(Math.max(limit, 1), 50)
    : 10;

  const result = await database.query(
    `SELECT
        o.id AS order_id,
        o.customer_id,
        p.id AS payment_id,
        p.provider_session_id,
        p.created_at

     FROM public.payments p

     JOIN public.orders o
       ON o.id = p.order_id

     JOIN public.maya_payment_attempts a
       ON a.order_id = o.id

     WHERE p.payment_method = 'MAYA'

       AND p.status = 'PENDING'

       AND o.status = 'PENDING'

       AND a.status = 'SESSION_CREATED'

       AND p.provider_session_id IS NOT NULL

       AND a.provider_session_id =
           p.provider_session_id

     ORDER BY p.created_at ASC, p.id ASC

     LIMIT $1`,

    [safeLimit]
  );

  return result.rows;
}

// ============================================
// RECONCILE ONE PAYMENT
// ============================================

async function reconcilePayment(candidate) {
  const result = await verifyOrderPayment(
    candidate.customer_id,
    candidate.order_id
  );

  if (result.verified) {
    return {
      order_id: candidate.order_id,

      payment_id: candidate.payment_id,

      result: result.already_confirmed
        ? "ALREADY_CONFIRMED"
        : "CONFIRMED",

      provider_status:
        result.provider_status
    };
  }

  return {
    order_id: candidate.order_id,

    payment_id: candidate.payment_id,

    result: result.requires_review
      ? "REVIEW_REQUIRED"
      : "NOT_CONFIRMED",

    provider_status:
      result.provider_status || "UNKNOWN"
  };
}

// ============================================
// AUTOMATIC RECONCILIATION BATCH
// ============================================

async function reconcilePendingPayments(
  limit = 10
) {
  const candidates =
    await findPendingPayments(limit);

  const summary = {
    checked: candidates.length,
    confirmed: 0,
    already_confirmed: 0,
    not_confirmed: 0,
    requires_review: 0,
    errors: 0,
    results: [],
    ai_used: false
  };

  for (const candidate of candidates) {
    try {
      const result =
        await reconcilePayment(candidate);

      switch (result.result) {
        case "CONFIRMED":
          summary.confirmed++;
          break;

        case "ALREADY_CONFIRMED":
          summary.already_confirmed++;
          break;

        case "REVIEW_REQUIRED":
          summary.requires_review++;
          break;

        default:
          summary.not_confirmed++;
      }

      summary.results.push(result);

    } catch (error) {
      summary.errors++;

      summary.results.push({
        order_id: candidate.order_id,

        payment_id: candidate.payment_id,

        result: "ERROR",

        code:
          error.code || "RECONCILIATION_ERROR"
      });

      console.error(
        "Maya reconciliation failed:",
        {
          orderId: candidate.order_id,

          code: error.code,

          message: error.message
        }
      );
    }
  }

  return summary;
}

module.exports = {
  findPendingPayments,
  reconcilePayment,
  reconcilePendingPayments
};
