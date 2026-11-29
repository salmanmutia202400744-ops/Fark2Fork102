
const { z } = require("zod");

const paymentVerification =
  require("../services/paymentVerificationService");

const ApiError =
  require("../utils/ApiError");

const requestSchema = z.object({
  order_id: z.string().uuid()
}).strict();

// ============================================
// VERIFY CUSTOMER PAYMENT
// ============================================

async function verifyPayment(
  req,
  res,
  next
) {
  try {
    if (req.user.role !== "CUSTOMER") {
      throw new ApiError(
        403,

        "FORBIDDEN",

        "Only customers can verify their payments."
      );
    }

    const result =
      requestSchema.safeParse(req.body);

    if (!result.success) {
      throw new ApiError(
        422,

        "INVALID_PAYMENT_REQUEST",

        "Provide a valid order ID.",

        result.error.flatten()
      );
    }

    const data =
      await paymentVerification
        .verifyOrderPayment(
          req.user.id,

          result.data.order_id
        );

    return res.status(200).json({
      success: true,

      message:
        data.verified

          ? data.already_confirmed

            ? "Payment was already verified."

            : "Payment verified and order confirmed."

          : "Payment has not been confirmed.",

      data
    });

  } catch (error) {
    next(error);
  }
}

module.exports = {
  verifyPayment
};
