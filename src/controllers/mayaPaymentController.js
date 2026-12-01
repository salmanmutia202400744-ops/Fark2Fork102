const { z } = require("zod");
const ApiError = require("../utils/ApiError");
const { startMayaPayment } = require("../services/paymentService");
const { getPaymentSession } = require("../services/paymentSessionService");

const schema = z.object({ order_id: z.string().uuid() }).strict();

function action(operation, successStatus) {
  return async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      const parsed = schema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, "INVALID_ORDER_ID", "A valid order ID is required.");
      const data = await operation(req.user.id, parsed.data.order_id.toLowerCase());
      res.status(successStatus(data)).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  };
}

module.exports = {
  createCheckout: action(startMayaPayment, data => data.resumed ? 200 : 201),
  checkoutStatus: action(getPaymentSession, () => 200)
};
