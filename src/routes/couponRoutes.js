const express = require("express");
const { z } = require("zod");
const { requireAuth, requireRole } = require("../middleware/authMiddleware");
const validate = require("../middleware/validate");
const { normalizeCode } = require("../services/couponService");
const { quoteCheckout } = require("../services/checkoutService");
const { listAvailableCoupons } = require("../repositories/couponRepository");

const router = express.Router();
const quoteSchema = z.object({
  address_id: z.string().uuid(),
  coupon_code: z.string().max(64).optional()
}).strict();

router.get("/", requireAuth, requireRole("CUSTOMER"), async (req, res, next) => {
  try {
    const data = await listAvailableCoupons();
    res.set("Cache-Control", "no-store").json({ success: true, data });
  } catch (error) { next(error); }
});

router.post("/quote", requireAuth, requireRole("CUSTOMER"), validate(quoteSchema), async (req, res, next) => {
  try {
    const { address_id, coupon_code } = req.body;
    const data = await quoteCheckout(req.user.id, address_id, normalizeCode(coupon_code));
    res.set("Cache-Control", "no-store");
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});
module.exports = router;
