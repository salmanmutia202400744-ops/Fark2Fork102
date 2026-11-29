const {
  reconcilePendingPayments
} = require(
  "../services/paymentReconciliationService"
);

const INTERVAL_MS = 60 * 1000;
const BATCH_SIZE = 5;

let timer = null;
let running = false;
let activeRun = null;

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

            recovered:
              result.recovered,

            alreadyRecovered:
              result.already_recovered,

            notConfirmed:
              result.not_confirmed,

            requiresReview:
              result.requires_review,

            errors:
              result.errors,

            aiUsed: false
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

function startPaymentReconciliationJob() {
  if (timer) return;

  console.log(
    "Maya payment reconciliation and recovery enabled: every 60 seconds"
  );

  timer = setInterval(
    runPaymentReconciliation,
    INTERVAL_MS
  );

  runPaymentReconciliation();
}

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