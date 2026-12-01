
const express = require("express");
const { z } = require("zod");
const rateLimit = require("express-rate-limit");

const validate = require("../middleware/validate");

const {
  requireAuth
} = require("../middleware/authMiddleware");

const controller = require("../controllers/authController");
const { updateProfile } = require("../repositories/userRepository");
const { storeSchema } = require("./sellerProfileRoutes");

const router = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false
});

const registerSchema = z.object({
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().min(1).max(100),
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  phone: z.string().trim().max(30).optional(),
  account_type: z.enum(["CUSTOMER", "SELLER"]).default("CUSTOMER"),
  store: storeSchema.optional()
}).strict().superRefine((data, context) => {
  if (data.account_type === "SELLER" && (!data.store || !data.phone)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["store"], message: "Seller registration needs store information and a contact phone." });
  }
  if (data.account_type === "CUSTOMER" && data.store) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["store"], message: "Store information is for sellers." });
  }
});

const avatarUrl = z.string().trim().max(2000).refine(value => {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch { return false; }
}, "Use a public HTTPS image URL.").nullable();
const profileSchema = z.object({
  first_name: z.string().trim().min(1).max(100),
  last_name: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(30),
  avatar_url: avatarUrl
}).strict();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1)
}).strict();

const refreshSchema = z.object({
  refreshToken: z.string().min(1)
}).strict();

router.post(
  "/register",
  authLimiter,
  validate(registerSchema),
  controller.register
);

router.post(
  "/login",
  authLimiter,
  validate(loginSchema),
  controller.login
);

router.post("/admin/login", authLimiter, validate(loginSchema), controller.adminLogin);

router.post(
  "/refresh",
  authLimiter,
  validate(refreshSchema),
  controller.refresh
);

router.post(
  "/logout",
  requireAuth,
  validate(refreshSchema),
  controller.logout
);

router.get(
  "/me",
  requireAuth,
  controller.me
);

router.patch("/me", requireAuth, validate(profileSchema), async (req, res, next) => {
  try {
    const data = await updateProfile(req.user.id, req.body);
    res.set("Cache-Control", "no-store").json({ success: true, data });
  } catch (error) { next(error); }
});

module.exports = router;
