const { z } = require("zod");
const express = require("express");
const validate = require("../middleware/validate");
const { requireAuth, requireRole } = require("../middleware/authMiddleware");
const { normalizeCode } = require("../services/couponService");
const coupons = require("../repositories/couponRepository");
const ApiError = require("../utils/ApiError");

const limit = z.number().int().min(1).max(1_000_000).nullish();
const cents = z.number().int().min(0).max(999_999_999);
const date = z.string().datetime({ offset: true }).nullish();
const fields = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullish(),
  kind: z.enum(["PERCENT", "FIXED", "FREE_DELIVERY", "DELIVERY_DISCOUNT"]),
  value: cents,
  min_subtotal_cents: cents,
  max_discount_cents: cents.refine(value => value > 0).nullish(),
  starts_at: date, ends_at: date,
  max_redemptions: limit, max_per_customer: limit,
  active: z.boolean()
}).strict();

function validateTerms(input, context) {
  if ((input.kind === "FREE_DELIVERY" && (input.value !== 0 || input.max_discount_cents != null)) ||
      (input.kind !== "FREE_DELIVERY" && input.value <= 0) ||
      (input.kind === "PERCENT" && input.value > 10000)) {
    context.addIssue({ code: "custom", path: ["value"], message: "Enter a valid amount or percentage for this voucher." });
  }
  if (input.starts_at && input.ends_at && Date.parse(input.starts_at) >= Date.parse(input.ends_at)) {
    context.addIssue({ code: "custom", path: ["ends_at"], message: "The expiry must be after the start." });
  }
}

const router = express.Router();
router.use("/coupons", requireAuth, requireRole("SELLER"));

function handle(action, status = 200) {
  return async (req, res, next) => {
    try {
      const data = await action(req);
      if (!data) throw new ApiError(404, "VOUCHER_NOT_AVAILABLE", "Voucher unavailable. An approved seller profile is required to manage vouchers.");
      res.status(status).set("Cache-Control", "no-store").json({ success: true, data });
    } catch (error) {
      next(error.code === "23505" ? new ApiError(409, "COUPON_CODE_TAKEN", "That coupon code is already in use.") : error);
    }
  };
}

router.get("/coupons", handle(req => coupons.listSellerCoupons(req.user.id)));
router.post("/coupons", validate(fields.extend({ code: z.string().trim().min(2).max(40) }).superRefine(validateTerms)),
  handle(req => coupons.saveSellerCoupon(req.user.id, normalizeCode(req.body.code), req.body, true), 201));
router.patch("/coupons/:code", validate(fields.superRefine(validateTerms)),
  handle(req => coupons.saveSellerCoupon(req.user.id, normalizeCode(req.params.code), req.body, false)));
router.patch("/coupons/:code/active", validate(z.object({ active: z.boolean() }).strict()),
  handle(req => coupons.setSellerCouponActive(req.user.id, normalizeCode(req.params.code), req.body.active)));

module.exports = router;
