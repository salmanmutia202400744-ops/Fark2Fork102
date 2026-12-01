
const express = require("express");

const rateLimit =
  require("express-rate-limit");

const {
  requireAuth,

  requireRole

} = require("../middleware/authMiddleware");

const {
  createCheckout,
  checkoutStatus

} = require("../controllers/mayaPaymentController");

const {
  verifyPayment

} = require("../controllers/paymentVerificationController");

const router = express.Router();

// ============================================
// PAYMENT VERIFICATION RATE LIMIT
// ============================================

const verificationLimiter =
  rateLimit({
    windowMs: 60 * 1000,

    limit: 10,

    keyGenerator:
      req => req.user.id,

    standardHeaders: "draft-7",

    legacyHeaders: false,

    message: {
      success: false,

      error: {
        code:
          "PAYMENT_RATE_LIMIT",

        message:
          "Too many payment verification requests. Please try again shortly."
      }
    }
  });

// ============================================
// CREATE MAYA CHECKOUT
// ============================================

router.post(
  "/maya/checkout",

  requireAuth,

  requireRole("CUSTOMER"),

  verificationLimiter,

  createCheckout
);

// ============================================
// VERIFY EXISTING MAYA PAYMENT
// ============================================

router.post(
  "/maya/status",
  requireAuth,
  requireRole("CUSTOMER"),
  verificationLimiter,
  checkoutStatus
);

router.post(
  "/maya/verify",

  requireAuth,

  requireRole("CUSTOMER"),

  verificationLimiter,

  verifyPayment
);

module.exports = router;
