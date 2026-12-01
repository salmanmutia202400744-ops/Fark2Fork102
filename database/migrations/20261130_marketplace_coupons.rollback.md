# Marketplace coupon migration rollback

Validate the existing Supabase schema, grants and migration against a disposable copy before applying. The server database role needs permission to read and lock marketplace_coupons, read and insert marketplace_coupon_redemptions, and access the existing checkout tables. Apply the versioned migration before rolling out this backend revision. The migration creates no coupon rows.

For application rollback, redeploy the prior backend release and leave the additive columns, tables and financial history in place. Disable unused coupons in the authorized merchant database workflow. Historical discounted orders remain valid. A previous release can present gross top-product revenue, so use the updated report query for accounting validation.

Remove schema objects only in a separately approved, disposable environment after verifying that no orders, redemptions or discount history depend on them. Production rollback must retain those records.
