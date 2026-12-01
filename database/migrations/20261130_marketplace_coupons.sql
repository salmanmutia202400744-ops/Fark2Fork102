BEGIN;

CREATE TABLE public.marketplace_coupons (
    code text PRIMARY KEY CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{1,39}$'),
    active boolean NOT NULL DEFAULT false,
    starts_at timestamptz,
    ends_at timestamptz,
    kind text NOT NULL CHECK (kind IN ('FIXED', 'PERCENT')),
    value integer NOT NULL CHECK (value > 0 AND (kind <> 'PERCENT' OR value <= 10000)),
    min_subtotal_cents bigint NOT NULL DEFAULT 0 CHECK (min_subtotal_cents >= 0),
    max_redemptions integer CHECK (max_redemptions > 0),
    max_per_customer integer CHECK (max_per_customer > 0),
    CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
);

ALTER TABLE public.orders ADD COLUMN coupon_code text REFERENCES public.marketplace_coupons(code);
ALTER TABLE public.order_items ADD COLUMN discount_amount numeric(16,2) NOT NULL DEFAULT 0
    CHECK (discount_amount >= 0 AND discount_amount <= subtotal);

CREATE TABLE public.marketplace_coupon_redemptions (
    order_id uuid PRIMARY KEY REFERENCES public.orders(id),
    coupon_code text NOT NULL REFERENCES public.marketplace_coupons(code),
    discount_cents bigint NOT NULL CHECK (discount_cents > 0),
    redeemed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketplace_coupon_redemptions_code_idx
    ON public.marketplace_coupon_redemptions (coupon_code);

ALTER TABLE public.marketplace_coupons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.marketplace_coupon_redemptions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.marketplace_coupons, public.marketplace_coupon_redemptions FROM anon, authenticated;

COMMIT;
