const ApiError = require("../utils/ApiError");

function normalizeCode(value) {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" || !/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(value.trim().toUpperCase())) {
    throw new ApiError(422, "INVALID_COUPON", "Enter a coupon code with 2–40 letters, numbers, dashes or underscores.");
  }
  return value.trim().toUpperCase();
}

function calculateDiscount(coupon, subtotal, now = new Date()) {
  if (!coupon || !coupon.active) throw new ApiError(422, "INVALID_COUPON", "This coupon is unavailable.");
  if (coupon.starts_at && new Date(coupon.starts_at) > now) throw new ApiError(422, "COUPON_NOT_STARTED", "This coupon is not active yet.");
  if (coupon.ends_at && new Date(coupon.ends_at) <= now) throw new ApiError(422, "COUPON_EXPIRED", "This coupon has expired.");
  if (subtotal < Number(coupon.min_subtotal_cents)) throw new ApiError(422, "COUPON_MINIMUM", "The cart subtotal is below this coupon's minimum.");
  const discount = coupon.kind === "PERCENT"
    ? Number((BigInt(subtotal) * BigInt(coupon.value) + 5000n) / 10000n)
    : Number(coupon.value);
  if (discount <= 0 || discount >= subtotal) {
    throw new ApiError(422, "COUPON_AMOUNT_UNSUPPORTED", "This coupon cannot be applied to this cart amount.");
  }
  return discount;
}

async function getDiscount(client, code, userId, subtotal, groups = []) {
  if (!code) return null;
  const result = await client.query(
    `SELECT code, active, starts_at, ends_at, kind, value, min_subtotal_cents, max_redemptions, max_per_customer,
       seller_id, max_discount_cents, title
      FROM public.marketplace_coupons
      WHERE code = $1 FOR UPDATE`,
    [code]
  );
  const coupon = result.rows[0];
  if (!coupon) calculateDiscount(coupon, subtotal);
  const eligible = coupon.seller_id ? groups.filter(group => group.sellerId === coupon.seller_id) : groups;
  if (coupon.seller_id && !eligible.length) {
    throw new ApiError(422, "COUPON_WRONG_SELLER", "This voucher does not apply to the selected sellers.");
  }
  const merchandise = coupon.seller_id ? eligible[0].subtotalCents : subtotal;
  const delivery = eligible.reduce((sum, group) => sum + group.deliveryCents, 0);
  const shipping = ["FREE_DELIVERY", "DELIVERY_DISCOUNT"].includes(coupon.kind);
  const discount = coupon.seller_id || shipping
    ? calculateScopedDiscount(coupon, merchandise, delivery)
    : Math.min(calculateDiscount(coupon, merchandise), Number(coupon.max_discount_cents ?? merchandise));
  if (coupon.max_redemptions !== null || coupon.max_per_customer !== null) {
    // Coupon row lock serializes redemption. Cancelled orders release capacity.
    const { rows: [counts] } = await client.query(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE o.customer_id = $2) AS customer
       FROM public.marketplace_coupon_redemptions r
       JOIN public.orders o ON o.id = r.order_id
       WHERE r.coupon_code = $1 AND o.status <> 'CANCELLED'`,
      [code, userId]
    );
    if (coupon.max_redemptions !== null && Number(counts.total) >= coupon.max_redemptions) {
      throw new ApiError(422, "COUPON_REDEMPTION_LIMIT", "This coupon has reached its redemption limit.");
    }
    if (coupon.max_per_customer !== null && Number(counts.customer) >= coupon.max_per_customer) {
      throw new ApiError(422, coupon.seller_id ? "COUPON_CUSTOMER_LIMIT" : "COUPON_REDEMPTION_LIMIT", "You have reached your use limit for this coupon.");
    }
  }
  return { code, discount, shipping, sellerId: coupon.seller_id, title: coupon.title, kind: coupon.kind };
}

function calculateScopedDiscount(coupon, merchandise, delivery, now = new Date()) {
  if (!coupon.active) throw new ApiError(422, "COUPON_INACTIVE", "This coupon is currently inactive.");
  if (coupon.starts_at && new Date(coupon.starts_at) > now) throw new ApiError(422, "COUPON_NOT_STARTED", "This coupon is not active yet.");
  if (coupon.ends_at && new Date(coupon.ends_at) <= now) throw new ApiError(422, "COUPON_EXPIRED", "This coupon has expired.");
  if (merchandise < Number(coupon.min_subtotal_cents)) throw new ApiError(422, "COUPON_MINIMUM", "Eligible merchandise is below this coupon’s minimum.");
  const shipping = ["FREE_DELIVERY", "DELIVERY_DISCOUNT"].includes(coupon.kind);
  const limit = shipping ? delivery : merchandise;
  const amount = coupon.kind === "FREE_DELIVERY" ? delivery
    : coupon.kind === "PERCENT" ? Number((BigInt(merchandise) * BigInt(coupon.value) + 5000n) / 10000n)
      : Number(coupon.value);
  const discount = Math.min(limit, amount, coupon.max_discount_cents == null ? limit : Number(coupon.max_discount_cents));
  if (discount <= 0) throw new ApiError(422, "COUPON_AMOUNT_UNSUPPORTED", "This coupon has no eligible amount to discount.");
  return discount;
}

function recordRedemption(client, coupon, orderId) {
  return client.query(
    `INSERT INTO public.marketplace_coupon_redemptions (coupon_code, order_id, discount_cents, delivery_discount_cents)
     VALUES ($1, $2, $3, $4)`,
    [coupon.code, orderId, coupon.discount, coupon.shipping ? coupon.discount : 0]
  );
}

function allocateDiscount(lines, discount) {
  const total = lines.reduce((sum, line) => sum + BigInt(line.lineCents), 0n);
  const allocation = lines.map((line) => {
    const exact = BigInt(line.lineCents) * BigInt(discount);
    return { id: line.product.id, cents: Number(exact / total), remainder: exact % total };
  });
  allocation.sort((a, b) => a.remainder === b.remainder ? a.id.localeCompare(b.id) : a.remainder > b.remainder ? -1 : 1);
  const remaining = discount - allocation.reduce((sum, item) => sum + item.cents, 0);
  for (const item of allocation.slice(0, remaining)) item.cents++;
  return new Map(allocation.map(({ id, cents }) => [id, cents]));
}

module.exports = { normalizeCode, calculateDiscount, calculateScopedDiscount, getDiscount, recordRedemption, allocateDiscount };
