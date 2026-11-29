
const app = require("./app");

const env = require("./config/environment");

const {
  pool
} = require("./config/database");

const {
  startInventoryCleanupJob,

  stopInventoryCleanupJob

} = require("./jobs/expireReservations");

const {
  startPaymentReconciliationJob,

  stopPaymentReconciliationJob

} = require("./jobs/reconcilePayments");

// ============================================
// SERVER STATE
// ============================================

let shuttingDown = false;

// ============================================
// START EXPRESS SERVER
// ============================================

const server = app.listen(
  env.PORT,
  "0.0.0.0",
  () => {
    console.log(
      `Farm2Fork API running on port ${env.PORT}`
    );

    startInventoryCleanupJob();

    startPaymentReconciliationJob();
  }
);

// ============================================
// GRACEFUL SHUTDOWN
// ============================================

async function shutdown(signal) {
  if (shuttingDown) return;

  shuttingDown = true;

  console.log(
    `Received ${signal}. Shutting down...`
  );

  const forceShutdown = setTimeout(
    () => {
      console.error(
        "Graceful shutdown timed out."
      );

      process.exit(1);
    },
    25000
  );

  forceShutdown.unref();

  try {
    stopInventoryCleanupJob();

    await stopPaymentReconciliationJob();

    server.close(async () => {
      try {
        await pool.end();

        clearTimeout(forceShutdown);

        console.log(
          "Farm2Fork server stopped."
        );

        process.exit(0);

      } catch (error) {
        console.error(
          "Database shutdown failed:",
          error.message
        );

        process.exit(1);
      }
    });

  } catch (error) {
    console.error(
      "Shutdown error:",
      error.message
    );

    process.exit(1);
  }
}

// ============================================
// PROCESS SIGNALS
// ============================================

process.on(
  "SIGINT",
  () => shutdown("SIGINT")
);

process.on(
  "SIGTERM",
  () => shutdown("SIGTERM")
);
