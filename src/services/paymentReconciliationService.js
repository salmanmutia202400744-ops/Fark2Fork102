const database = require("../config/database");

const {
  verifyOrderPayment
} = require("./paymentVerificationService");

const {
  recoverOrderPayment
} = require("./paymentRecoveryService");

const RECOVERABLE_STATUSES = new Set([
  "PAYMENT_FAILED",
  "PAYMENT_EXPIRED",
  "PAYMENT_CANCELLED"
]);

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

     ORDER BY p.updated_at ASC NULLS FIRST,
              p.created_at ASC,
              p.id ASC

     LIMIT $1`,
    [safeLimit]
  );

  return result.rows;
}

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

      provider_status: result.provider_status
    };
  }

  if (
    !result.requires_review &&
    result.provider_is_paid === false &&
    RECOVERABLE_STATUSES.has(result.provider_status)
  ) {
    const recovery = await recoverOrderPayment(
      candidate.customer_id,
      candidate.order_id
    );

    return {
      order_id: candidate.order_id,
      payment_id: candidate.payment_id,

      result: recovery.recovered
        ? (
            recovery.already_recovered
              ? "ALREADY_RECOVERED"
              : "RECOVERED"
          )
        : "REVIEW_REQUIRED",

      provider_status:
        recovery.provider_status || "UNKNOWN",

      stock_restored:
        recovery.stock_restored === true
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

// Rotate pending payments to prevent the oldest
// unresolved records from blocking newer payments.
async function recordReconciliationCheck(paymentId) {
  await database.query(
    `UPDATE public.payments

     SET updated_at = NOW()

     WHERE id = $1
       AND status = 'PENDING'`,
    [paymentId]
  );
}

async function reconcilePendingPayments(limit = 10) {
  const candidates =
    await findPendingPayments(limit);

  const summary = {
    checked: candidates.length,
    confirmed: 0,
    already_confirmed: 0,
    recovered: 0,
    already_recovered: 0,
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

        case "RECOVERED":
          summary.recovered++;
          break;

        case "ALREADY_RECOVERED":
          summary.already_recovered++;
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
        code: error.code || "RECONCILIATION_ERROR"
      });

      console.error(
        "Maya reconciliation failed:",
        {
          orderId: candidate.order_id,
          code: error.code,
          message: error.message
        }
      );

    } finally {
      try {
        await recordReconciliationCheck(
          candidate.payment_id
        );
      } catch (error) {
        console.error(
          "Unable to record reconciliation check:",
          {
            paymentId: candidate.payment_id,
            code: error.code
          }
        );
      }
    }
  }

  return summary;
}

module.exports = {
  findPendingPayments,
  reconcilePayment,
  reconcilePendingPayments
};