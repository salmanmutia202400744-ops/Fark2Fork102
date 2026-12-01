BEGIN;

-- Apply after 20261130_marketplace_coupons.sql. Existing rows keep their prior totals.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS avatar_url text;
ALTER TABLE public.seller_profiles
    ADD COLUMN IF NOT EXISTS delivery_fee numeric(16,2) NOT NULL DEFAULT 0;
ALTER TABLE public.seller_profiles
    ADD CONSTRAINT farm2fork_delivery_fee_nonnegative CHECK (delivery_fee >= 0);

ALTER TABLE public.marketplace_coupons
    ADD COLUMN seller_id uuid REFERENCES public.seller_profiles(id),
    ADD COLUMN title text,
    ADD COLUMN description text,
    ADD COLUMN max_discount_cents bigint CHECK (max_discount_cents > 0);
ALTER TABLE public.marketplace_coupons
    DROP CONSTRAINT marketplace_coupons_kind_check,
    DROP CONSTRAINT marketplace_coupons_check,
    ADD CONSTRAINT marketplace_coupons_kind_check
      CHECK (kind IN ('FIXED', 'PERCENT', 'FREE_DELIVERY', 'DELIVERY_DISCOUNT')),
    ADD CONSTRAINT marketplace_coupons_value_check CHECK (
      (kind = 'FREE_DELIVERY' AND value = 0) OR
      (kind <> 'FREE_DELIVERY' AND value > 0 AND (kind <> 'PERCENT' OR value <= 10000))
    );
CREATE INDEX marketplace_coupons_seller_idx ON public.marketplace_coupons(seller_id);

ALTER TABLE public.orders
    ADD COLUMN delivery_discount_amount numeric(16,2) NOT NULL DEFAULT 0 CHECK (delivery_discount_amount BETWEEN 0 AND delivery_fee),
    ADD COLUMN checkout_quote_version text;
ALTER TABLE public.seller_orders
    ADD COLUMN delivery_discount_amount numeric(16,2) NOT NULL DEFAULT 0 CHECK (delivery_discount_amount BETWEEN 0 AND delivery_fee);
ALTER TABLE public.marketplace_coupon_redemptions
    ADD COLUMN delivery_discount_cents bigint NOT NULL DEFAULT 0 CHECK (delivery_discount_cents BETWEEN 0 AND discount_cents);

COMMIT;
