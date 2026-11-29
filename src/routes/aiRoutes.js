
const express = require("express");

const rateLimit = require(
  "express-rate-limit"
);

const {
  requireAuth,
  requireRole
} = require("../middleware/authMiddleware");

const controller = require(
  "../controllers/aiController"
);

const analyticsController = require(
  "../controllers/aiAnalyticsController"
);

const mealPlanController = require(
  "../controllers/mealPlanController"
);

const router = express.Router();

// All AI endpoints require authentication.
router.use(requireAuth);

// ============================================
// API RATE LIMITING
// ============================================

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,

  limit: 5,

  keyGenerator: req => req.user.id,

  message: {
    success: false,

    message:
      "Please wait before sending another message."
  },

  standardHeaders: "draft-7",

  legacyHeaders: false
});

// ============================================
// AI CHAT
// ============================================

router.post(
  "/chat",

  aiLimiter,

  controller.chat
);

// ============================================
// AI CONVERSATIONS
// ============================================

router.get(
  "/conversations",

  controller.conversations
);

router.get(
  "/conversations/:id/messages",

  controller.messages
);

router.delete(
  "/conversations/:id",

  controller.removeConversation
);

// ============================================
// CUSTOMER RECIPE BOOK
// ============================================

router.get(
  "/recipes",

  requireRole("CUSTOMER"),

  controller.recipes
);

router.post(
  "/recipes",

  requireRole("CUSTOMER"),

  controller.saveRecipe
);

router.delete(
  "/recipes/:id",

  requireRole("CUSTOMER"),

  controller.removeRecipe
);

// ============================================
// CUSTOMER MEAL PLANNER
// ============================================

// Generate and automatically save.
router.post(
  "/meal-plans/generate",

  requireRole("CUSTOMER"),

  aiLimiter,

  mealPlanController.generate
);

// List saved plans.
router.get(
  "/meal-plans",

  requireRole("CUSTOMER"),

  mealPlanController.list
);

// Validate current shopping-list prices
// and stock without calling Gemini.
router.get(
  "/meal-plans/:id/shopping-list",

  requireRole("CUSTOMER"),

  mealPlanController.shoppingList
);

// Retrieve an individual plan.
router.get(
  "/meal-plans/:id",

  requireRole("CUSTOMER"),

  mealPlanController.get
);

// Delete a saved plan.
router.delete(
  "/meal-plans/:id",

  requireRole("CUSTOMER"),

  mealPlanController.remove
);

// ============================================
// SELLER RESTOCKING
// ============================================

router.post(
  "/restock",

  requireRole("SELLER"),

  controller.restock
);

// ============================================
// SELLER SALES ANALYTICS
// ============================================

router.get(
  "/analytics",

  requireRole("SELLER"),

  analyticsController.analytics
);

// ============================================
// SELLER INVENTORY MONITORING
// ============================================

router.get(
  "/inventory",

  requireRole("SELLER"),

  analyticsController.inventory
);

module.exports = router;
