
const {
  reconcilePendingPayments
} = require(
  "../services/paymentReconciliationService"
);

// ============================================
// RECONCILIATION SETTINGS
// ============================================

const INTERVAL_MS = 60 * 1000;

const BATCH_SIZE = 5;

let timer = null;

let running = false;

let activeRun = null;

// ============================================
// EXECUTE RECONCILIATION
// ============================================

async function runPaymentReconciliation() {
  if (running) {
    return {
      skipped: true
    };
  }

  running = true;

  activeRun = (async () => {
    try {
      const result =
        await reconcilePendingPayments(
          BATCH_SIZE
        );

      if (result.checked > 0) {
        console.log(
          "Maya reconciliation completed:",
          {
            checked: result.checked,

            confirmed: result.confirmed,

            alreadyConfirmed:
              result.already_confirmed,

            notConfirmed:
              result.not_confirmed,

            requiresReview:
              result.requires_review,

            errors: result.errors
          }
        );
      }

      return result;

    } catch (error) {
      console.error(
        "Maya reconciliation job failed:",
        error.message
      );

      return {
        failed: true
      };
    }
  })();

  try {
    return await activeRun;

  } finally {
    running = false;
    activeRun = null;
  }
}

// ============================================
// START BACKGROUND JOB
// ============================================

function startPaymentReconciliationJob() {
  if (timer) return;

  console.log(
    "Maya payment reconciliation enabled: every 60 seconds"
  );

  timer = setInterval(
    runPaymentReconciliation,
    INTERVAL_MS
  );

  runPaymentReconciliation();
}

// ============================================
// STOP BACKGROUND JOB
// ============================================

async function stopPaymentReconciliationJob() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }

  if (activeRun) {
    await activeRun;
  }
}

module.exports = {
  runPaymentReconciliation,

  startPaymentReconciliationJob,

  stopPaymentReconciliationJob
};
