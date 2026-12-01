const express = require("express");

const router = express.Router();

const results = {
  success: {
    color: "#15803d",
    icon: "✓",
    title: "Payment Submitted",
    message:
      "Your payment session has returned successfully. Farm2Fork verifies your payment independently."
  },

  failure: {
    color: "#dc2626",
    icon: "!",
    title: "Payment Unsuccessful",
    message:
      "Your payment session reported a problem. Check your order status before attempting another payment."
  },

  cancel: {
    color: "#d97706",
    icon: "×",
    title: "Checkout Cancelled",
    message:
      "You have returned from the cancelled checkout session. Farm2Fork will check your payment and reservation status."
  }
};

function renderPage(result) {
  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">

  <meta name="viewport"
        content="width=device-width, initial-scale=1">

  <title>Farm2Fork | ${result.title}</title>

  <style>
    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 20px;
      background: #f0fdf4;
      font-family: Arial, sans-serif;
      color: #172b1c;
    }

    .card {
      width: 100%;
      max-width: 440px;
      background: white;
      border: 1px solid #dcfce7;
      border-radius: 24px;
      padding: 36px 26px;
      text-align: center;
      box-shadow: 0 15px 50px #14532d15;
    }

    .brand {
      color: #15803d;
      font-size: 24px;
      font-weight: 800;
      margin-bottom: 28px;
    }

    .icon {
      width: 85px;
      height: 85px;
      margin: auto;
      display: grid;
      place-items: center;
      border-radius: 50%;
      background: ${result.color}15;
      color: ${result.color};
      font-size: 48px;
      font-weight: bold;
    }

    h1 {
      font-size: 26px;
      margin: 24px 0 12px;
    }

    p {
      color: #647067;
      line-height: 1.7;
      font-size: 15px;
    }

    .notice {
      margin-top: 24px;
      padding: 16px;
      background: #f8faf8;
      border-radius: 12px;
      font-size: 13px;
      line-height: 1.6;
    }

    .footer {
      margin-top: 30px;
      color: #849087;
      font-size: 12px;
    }
  </style>
</head>

<body>
  <main class="card">

    <div class="brand">Farm2Fork</div>

    <div class="icon">${result.icon}</div>

    <h1>${result.title}</h1>

    <p>${result.message}</p>

    <div class="notice">
      Return to Farm2Fork and check your order status.
      <br>
      Do not submit another payment until your
      transaction status has been confirmed.
    </div>

    <div class="footer">
      Farm2Fork &bull; Agricultural Marketplace
    </div>

  </main>
</body>
</html>
  `;
}

const { frontendReturnOrigin, returnUrl } = require("../utils/mayaReturn");

router.get("/:result", (req, res, next) => {
  const result = Object.hasOwn(results, req.params.result)
    ? results[req.params.result]
    : null;

  if (!result) {
    return res.status(404).json({
      success: false,
      error: {
        code: "NOT_FOUND",
        message: "Payment result page not found."
      }
    });
  }

  res.set("Cache-Control", "no-store");
  try {
    const frontend = frontendReturnOrigin();
    if (frontend) {
      const target = req.params.result === "cancel" ? "cancelled" : req.params.result;
      return res.redirect(303, returnUrl(frontend, target, req.query.order_id));
    }
  } catch (error) { return next(error); }

  return res
    .status(200)
    .type("html")
    .send(renderPage(result));
});

module.exports = router;
