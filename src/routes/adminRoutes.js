const express = require("express");
const { z } = require("zod");
const { requireAuth, requireRole } = require("../middleware/authMiddleware");
const { listSellersByStatus, approvePendingSeller } = require("../repositories/sellerProfileRepository");
const ApiError = require("../utils/ApiError");

const router = express.Router();
const sellerId = z.string().uuid();
const reviewStatus = z.enum(["PENDING", "APPROVED"]).default("PENDING");

router.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
router.use(requireAuth, requireRole("ADMIN"));

router.get("/sellers", async (req, res, next) => {
  try {
    const status = reviewStatus.safeParse(req.query.status);
    if (!status.success) throw new ApiError(422, "INVALID_REVIEW_STATUS", "Choose pending or approved sellers.");
    res.json({ success: true, data: await listSellersByStatus(status.data) });
  } catch (error) { next(error); }
});

router.patch("/sellers/:id/approve", async (req, res, next) => {
  try {
    const parsed = sellerId.safeParse(req.params.id);
    if (!parsed.success) throw new ApiError(422, "INVALID_SELLER_ID", "A valid seller profile ID is required.");
    const seller = await approvePendingSeller(parsed.data);
    if (!seller) throw new ApiError(409, "SELLER_NOT_PENDING", "This seller is no longer awaiting approval.");
    res.json({ success: true, data: seller });
  } catch (error) { next(error); }
});

module.exports = router;
