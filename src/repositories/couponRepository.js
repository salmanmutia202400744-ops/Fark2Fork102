const { query } = require("../config/database");

const inputColumns = [
  "title", "description", "kind", "value", "min_subtotal_cents", "max_discount_cents",
  "starts_at", "ends_at", "max_redemptions", "max_per_customer", "active"
];

async function listSellerCoupons(userId) {
  const { rows } = await query(
    `SELECT c.*, (SELECT COUNT(*)::integer FROM public.marketplace_coupon_redemptions r
      JOIN public.orders o ON o.id = r.order_id
      WHERE r.coupon_code = c.code AND o.status <> 'CANCELLED') AS redemption_count,
      (SELECT COUNT(*)::integer FROM public.marketplace_coupon_redemptions r
      WHERE r.coupon_code = c.code) AS historical_redemption_count
     FROM public.marketplace_coupons c JOIN public.seller_profiles s ON s.id = c.seller_id
     WHERE s.user_id = $1 ORDER BY c.code`,
    [userId]
  );
  return rows;
}

async function listAvailableCoupons() {
  const { rows } = await query(
    `SELECT c.code, c.title, c.description, c.kind, c.value, c.min_subtotal_cents,
       c.max_discount_cents, c.ends_at, s.store_name
     FROM public.marketplace_coupons c LEFT JOIN public.seller_profiles s ON s.id = c.seller_id
     WHERE c.active AND (c.starts_at IS NULL OR c.starts_at <= now()) AND (c.ends_at IS NULL OR c.ends_at > now())
       AND (c.seller_id IS NULL OR s.verification_status = 'APPROVED')
     ORDER BY c.ends_at NULLS LAST, c.code LIMIT 100`
  );
  return rows;
}

async function saveSellerCoupon(userId, code, data, create) {
  const values = [userId, code, ...inputColumns.map(key => data[key] ?? null)];
  const placeholders = inputColumns.map((_, index) => "$" + (index + 3));
  const statement = create
    ? `INSERT INTO public.marketplace_coupons (seller_id, code, ${inputColumns.join(", ")})
       SELECT id, $2, ${placeholders.join(", ")} FROM public.seller_profiles
       WHERE user_id = $1 AND verification_status = 'APPROVED' RETURNING *`
    : `UPDATE public.marketplace_coupons c SET ${inputColumns.map((column, index) => column + " = " + placeholders[index]).join(", ")}
       FROM public.seller_profiles s WHERE s.user_id = $1 AND s.verification_status = 'APPROVED'
       AND c.seller_id = s.id AND c.code = $2 RETURNING c.*`;
  const { rows } = await query(statement, values);
  return rows[0];
}

async function setSellerCouponActive(userId, code, active) {
  const { rows } = await query(
    `UPDATE public.marketplace_coupons c SET active = $3
     FROM public.seller_profiles s WHERE s.user_id = $1 AND c.seller_id = s.id AND c.code = $2
       AND (s.verification_status = 'APPROVED' OR NOT $3::boolean) RETURNING c.*`,
    [userId, code, active]
  );
  return rows[0];
}

module.exports = { listSellerCoupons, listAvailableCoupons, saveSellerCoupon, setSellerCouponActive };
