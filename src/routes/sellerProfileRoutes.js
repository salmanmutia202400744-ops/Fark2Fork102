const express = require("express");
const { z } = require("zod");
const { requireAuth, requireRole } = require("../middleware/authMiddleware");
const validate = require("../middleware/validate");
const ApiError = require("../utils/ApiError");
const profiles = require("../repositories/sellerProfileRepository");

const storeSchema = z.object({
  name: z.string().trim().min(2).max(150),
  location: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional()
}).strict();
const feeSchema = z.object({
  delivery_fee: z.string().regex(/^\d{1,7}(?:\.\d{1,2})?$/, "Enter a nonnegative amount with up to two decimal places.")
}).strict();

const router = express.Router();
router.use(requireAuth, requireRole("SELLER"));

function handle(operation) {
  return async (req, res, next) => {
    try {
      const data = await operation(req.user.id, req.body);
      if (!data) throw new ApiError(404, "SELLER_PROFILE_NOT_FOUND", "Seller profile not found.");
      res.set("Cache-Control", "no-store").json({ success: true, data });
    } catch (error) { next(error); }
  };
}

router.get("/profile", handle(profiles.getSellerProfile));
router.patch("/profile", validate(storeSchema), handle(profiles.updateStore));
router.get("/delivery-settings", handle(profiles.getSellerProfile));
router.patch("/delivery-settings", validate(feeSchema), handle((id, data) => profiles.updateDelivery(id, data.delivery_fee)));

module.exports = { router, storeSchema };
