
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const env = require("./config/environment");

// ============================================
// IMPORT ROUTES
// ============================================

const healthRoutes = require("./routes/healthRoutes");
const authRoutes = require("./routes/authRoutes");
const categoryRoutes = require("./routes/categoryRoutes");
const productRoutes = require("./routes/productRoutes");
const cartRoutes = require("./routes/cartRoutes");
const sellerRoutes = require("./routes/sellerRoutes");
const checkoutRoutes = require("./routes/checkoutRoutes");
const couponRoutes = require("./routes/couponRoutes");
const { router: sellerProfileRoutes } = require("./routes/sellerProfileRoutes");
const sellerCouponRoutes = require("./routes/sellerCouponRoutes");
const adminRoutes = require("./routes/adminRoutes");
const mayaPaymentRoutes = require("./routes/mayaPaymentRoutes");
const addressRoutes = require("./routes/addressRoutes");
const orderRoutes = require("./routes/orderRoutes");
const sellerOrderRoutes = require("./routes/sellerOrderRoutes");
const aiRoutes = require("./routes/aiRoutes");

// Maya payment browser return pages
const paymentReturnRoutes = require(
  "./routes/paymentReturnRoutes"
);

// ============================================
// ERROR HANDLERS
// ============================================

const {
  requestId,
  notFound,
  errorHandler
} = require("./middleware/errorHandler");

// ============================================
// EXPRESS APPLICATION
// ============================================

const app = express();

app.disable("x-powered-by");
app.set("trust proxy", 1);

// ============================================
// ALLOWED FRONTEND ORIGINS
// ============================================

const allowedOrigins = env.ALLOWED_ORIGINS
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

// ============================================
// GLOBAL SECURITY MIDDLEWARE
// ============================================

app.use(requestId);
app.use(helmet());

// ============================================
// CORS CONFIGURATION
// ============================================

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }

      const error = new Error(
        "CORS origin not allowed"
      );

      error.status = 403;
      error.code = "CORS_FORBIDDEN";

      return callback(error);
    }
  })
);

// ============================================
// GENERAL API RATE LIMIT
// ============================================

app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false
  })
);

// ============================================
// MAYA PAYMENT RETURN PAGES
// ============================================

// These pages display browser feedback only.
// They must never confirm a payment or modify stock.
// Payment verification remains server-side.

// The earlier paymentReturnRoutes.js uses inline CSS.
// Allow inline styles only for these return pages.

app.use(
  "/payment",

  helmet.contentSecurityPolicy({
    directives: {
      defaultSrc: ["'none'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'none'"],
      imgSrc: ["'self'", "data:"],
      fontSrc: ["'self'"],
      connectSrc: ["'none'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"]
    }
  }),

  paymentReturnRoutes
);

// ============================================
// FUTURE MAYA WEBHOOK ROUTES
// ============================================

// Register any required raw-body webhook middleware
// before the express.json middleware.

// ============================================
// REQUEST BODY PARSER
// ============================================

app.use(
  express.json({
    limit: "1mb"
  })
);

// ============================================
// ROOT ENDPOINT
// ============================================

app.get("/", (req, res) => {
  res.json({
    success: true,

    data: {
      name: "Farm2Fork Backend",
      version: "1.0.0",
      api: "/api/v1"
    }
  });
});

// ============================================
// HEALTH
// ============================================

app.use(
  "/api/v1/health",
  healthRoutes
);

// ============================================
// AUTHENTICATION
// ============================================

app.use(
  "/api/v1/auth",
  authRoutes
);

// ============================================
// MARKETPLACE CATALOG
// ============================================

app.use(
  "/api/v1/categories",
  categoryRoutes
);

app.use(
  "/api/v1/products",
  productRoutes
);

// ============================================
// CUSTOMER SHOPPING CART
// ============================================

app.use(
  "/api/v1/cart",
  cartRoutes
);

// ============================================
// SELLER MANAGEMENT
// ============================================

app.use(
  "/api/v1/seller",
  sellerRoutes
);

// ============================================
// SELLER ORDER MANAGEMENT
// ============================================

app.use(
  "/api/v1/seller/orders",
  sellerOrderRoutes
);

// ============================================
// CUSTOMER CHECKOUT
// ============================================

app.use(
  "/api/v1/checkout",
  checkoutRoutes
);
app.use("/api/v1/coupons", couponRoutes);
app.use("/api/v1/seller", sellerCouponRoutes);
app.use("/api/v1/seller", sellerProfileRoutes);
app.use("/api/v1/admin", adminRoutes);

// ============================================
// MAYA PAYMENT API
// ============================================

app.use(
  "/api/v1/payments",
  mayaPaymentRoutes
);

// ============================================
// CUSTOMER ORDER MANAGEMENT
// ============================================

app.use(
  "/api/v1/orders",
  orderRoutes
);

// ============================================
// CUSTOMER DELIVERY ADDRESSES
// ============================================

app.use(
  "/api/v1/addresses",
  addressRoutes
);

// ============================================
// FARM2FORK AI ASSISTANT
// ============================================

app.use(
  "/api/v1/ai",
  aiRoutes
);

// ============================================
// GLOBAL ERROR HANDLERS
// MUST ALWAYS BE LAST
// ============================================

app.use(notFound);
app.use(errorHandler);

// ============================================
// EXPORT APPLICATION
// ============================================

module.exports = app;
