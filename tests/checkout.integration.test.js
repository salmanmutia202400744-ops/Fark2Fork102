const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const fixture = process.env.FARM2FORK_CHECKOUT_TEST_URL;
test("checkout, coupon redemption and seller eligibility on disposable PostgreSQL", { skip: !fixture, timeout: 30000 }, async (t) => {
  const target = new URL(fixture);
  assert.equal(target.protocol, "postgresql:");
  assert.equal(target.hostname, "127.0.0.1");
  assert.match(target.pathname, /^\/farm2fork_test_[a-z0-9_]+$/);
  assert.equal(target.searchParams.get("sslmode"), "disable");
  process.env.DATABASE_URL = fixture;
  process.env.NODE_ENV = "test";
  process.env.ALLOWED_ORIGINS = "http://localhost:5173,https://shop.example.test";
  process.env.JWT_SECRET = "test-only-placeholder-access-secret-000000";
  process.env.JWT_REFRESH_SECRET = "test-only-placeholder-refresh-secret-00000";

  const database = require("../src/config/database");
  const { pool } = database;
  const { createCheckoutOrder, quoteCheckout } = require("../src/services/checkoutService");
  const request = require("supertest")(require("../src/app"));
  const seller = require("../src/repositories/sellerOrderRepository");
  const analytics = require("../src/repositories/aiAnalyticsRepository");
  const sql = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
  t.after(() => pool.end());

  const identity = await pool.query("SELECT current_database() AS name, to_regclass('public.orders') AS existing");
  assert.match(identity.rows[0].name, /^farm2fork_test_/);
  assert.equal(identity.rows[0].existing, null, "Run only against a fresh disposable fixture database.");
  await pool.query(sql("fixtures/checkout-test-schema.sql"));
  await pool.query(sql("../database/migrations/20261130_marketplace_coupons.sql"));
  await pool.query(sql("../database/migrations/20261202_seller_checkout_profiles.sql"));
  await pool.query(`
    CREATE TYPE order_status AS ENUM ('PENDING','CONFIRMED','PROCESSING','SHIPPED','DELIVERED','CANCELLED','REFUNDED');
    ALTER TABLE seller_orders ADD COLUMN updated_at timestamptz DEFAULT now();
    CREATE TABLE order_status_history(order_id uuid NOT NULL, old_status text, new_status text, notes text, created_at timestamptz DEFAULT now());
  `);

  async function product(price) {
    const sellerId = crypto.randomUUID();
    await pool.query("INSERT INTO public.seller_profiles (id,store_name,verification_status) VALUES ($1,'Test farm','APPROVED')", [sellerId]);
    const { rows: [row] } = await pool.query(
      "INSERT INTO public.products (seller_id,name,price,stock_quantity,unit,status,minimum_order_quantity) VALUES ($1,'Test item',$2,20,'kg','ACTIVE',1) RETURNING id",
      [sellerId, price]
    );
    return { sellerId, id: row.id };
  }
  async function basket(products, user = crypto.randomUUID()) {
    const { rows: [address] } = await pool.query("INSERT INTO public.addresses (user_id) VALUES ($1) RETURNING id", [user]);
    const { rows: [cart] } = await pool.query("INSERT INTO public.carts (user_id) VALUES ($1) RETURNING id", [user]);
    for (const item of products) await pool.query("INSERT INTO public.cart_items (cart_id,product_id,quantity) VALUES ($1,$2,1)", [cart.id, item.id]);
    return { user, address: address.id };
  }
  const checkout = (cart, key, code) => createCheckoutOrder(cart.user, cart.address, key, code);
  await pool.query(
    "INSERT INTO public.marketplace_coupons (code,active,kind,value,max_redemptions) VALUES ('TEST-10',true,'PERCENT',1000,NULL),('TEST-ONE',true,'FIXED',100,1),('TEST-EXPIRED',true,'FIXED',100,NULL)"
  );
  await pool.query("UPDATE public.marketplace_coupons SET ends_at = now() - interval '1 second' WHERE code='TEST-EXPIRED'");

  await t.test("authoritative quote, cent allocation across sellers, and replay", async () => {
    const first = await product("100.01");
    const second = await product("49.99");
    const cart = await basket([first, second]);
    await assert.rejects(quoteCheckout(cart.user, cart.address, "TEST-EXPIRED"), { code: "COUPON_EXPIRED" });
    const quote = await quoteCheckout(cart.user, cart.address, "TEST-10");
    assert.equal(Number(quote.total_amount), 135);
    const order = await checkout(cart, "checkout-coupon", "TEST-10");
    const replay = await checkout(cart, "checkout-coupon", "TEST-10");
    assert.equal(replay.id, order.id);
    assert.equal(replay.already_created, true);
    await assert.rejects(checkout(cart, "checkout-coupon", null), { code: "IDEMPOTENCY_KEY_CONFLICT" });
    assert.equal(Number(order.total_amount), 135);
    const { rows: [amounts] } = await pool.query(
      "SELECT SUM(so.total_amount) AS net, SUM(oi.discount_amount) AS discounts FROM seller_orders so JOIN order_items oi ON oi.seller_order_id=so.id WHERE so.order_id=$1",
      [order.id]
    );
    assert.equal(Number(amounts.net), 135);
    assert.equal(Number(amounts.discounts), 15);
    const { rows: [audit] } = await pool.query(
      "SELECT (SELECT COUNT(*) FROM inventory_reservations WHERE order_id=$1) AS reservations, (SELECT COUNT(*) FROM marketplace_coupon_redemptions WHERE order_id=$1) AS redemptions",
      [order.id]
    );
    assert.deepEqual(audit, { reservations: "2", redemptions: "1" });
    assert.equal((await seller.findSellerOrders(first.sellerId, 10, 0))[0].fulfillment_eligible, false);
    await pool.query("UPDATE orders SET status='CONFIRMED' WHERE id=$1", [order.id]);
    await pool.query("UPDATE seller_orders SET status='CONFIRMED' WHERE order_id=$1", [order.id]);
    await pool.query("UPDATE inventory_reservations SET status='CONFIRMED' WHERE order_id=$1", [order.id]);
    await pool.query("INSERT INTO payments(order_id,amount,status,payment_method) VALUES($1,$2,'PAID','MAYA')", [order.id, order.total_amount]);
    assert.equal((await seller.findSellerOrders(first.sellerId, 10, 0))[0].fulfillment_eligible, true);
    const net = await analytics.getSalesSummary(first.sellerId, 30);
    assert.equal(Number(net.product_revenue), Number(net.total_revenue));
    assert.equal(Number((await analytics.getTopProducts(first.sellerId, 30))[0].revenue), Number(net.product_revenue));
  });

  await t.test("serializes the last coupon redemption across customers and permits reuse after cancellation", async () => {
    const customers = [await basket([await product(15)]), await basket([await product(16)])];
    const results = await Promise.allSettled(customers.map((cart, i) => checkout(cart, "compete-" + i, "TEST-ONE")));
    const accepted = results.find((result) => result.status === "fulfilled");
    const rejected = results.findIndex((result) => result.status === "rejected");
    assert(accepted);
    assert(rejected >= 0);
    assert.equal(results[rejected].reason.code, "COUPON_REDEMPTION_LIMIT");
    await pool.query("UPDATE orders SET status='CANCELLED' WHERE id=$1", [accepted.value.id]);
    const replacement = await checkout(customers[rejected], "compete-" + rejected, "TEST-ONE");
    assert.notEqual(replacement.id, accepted.value.id);
    const { rows: [count] } = await pool.query(
      "SELECT COUNT(*) FILTER(WHERE o.status<>'CANCELLED') AS active, COUNT(*) AS total FROM marketplace_coupon_redemptions r JOIN orders o ON o.id=r.order_id WHERE r.coupon_code='TEST-ONE'"
    );
    assert.deepEqual(count, { active: "1", total: "2" });
  });

  await t.test("preserves no-coupon checkout and validates address ownership", async () => {
    const cart = await basket([await product(18)]);
    await assert.rejects(quoteCheckout(crypto.randomUUID(), cart.address, null), { code: "ADDRESS_NOT_FOUND" });
    const order = await checkout(cart, "checkout-original", null);
    assert.equal(Number(order.total_amount), 18);
    assert.equal(Number(order.discount_amount), 0);
    assert.equal(order.coupon_code, null);
  });

  await t.test("scopes vouchers, snapshots delivery and rejects a changed quote before reservation", async () => {
    const first = await product("100.01");
    const second = await product("49.99");
    const cart = await basket([first, second]);
    await pool.query("UPDATE seller_profiles SET delivery_fee = CASE WHEN id=$1 THEN 50 ELSE 20 END WHERE id=ANY($2::uuid[])", [first.sellerId, [first.sellerId, second.sellerId]]);
    await pool.query(`INSERT INTO marketplace_coupons(code,kind,value,seller_id,active,max_discount_cents)
      VALUES ('FARM-PERCENT','PERCENT',1000,$1,true,700),('FARM-FIXED','FIXED',2500,$1,true,NULL),
             ('FARM-FREE','FREE_DELIVERY',0,$1,true,NULL),('FARM-SHIP','DELIVERY_DISCOUNT',9000,$1,true,NULL)`, [first.sellerId]);
    assert.equal((await quoteCheckout(cart.user, cart.address, "FARM-PERCENT")).discount_amount, "7.00");
    assert.equal((await quoteCheckout(cart.user, cart.address, "FARM-FIXED")).discount_amount, "25.00");
    const before = await quoteCheckout(cart.user, cart.address, "FARM-FREE");
    assert.deepEqual([before.delivery_fee, before.delivery_discount_amount, before.total_amount], ["70.00", "50.00", "170.00"]);
    assert.equal((await quoteCheckout(cart.user, cart.address, "FARM-SHIP")).delivery_discount_amount, "50.00");
    const wrong = await basket([second]);
    await assert.rejects(quoteCheckout(wrong.user, wrong.address, "FARM-FREE"), { code: "COUPON_WRONG_SELLER" });
    await pool.query("UPDATE seller_profiles SET delivery_fee=25 WHERE id=$1", [second.sellerId]);
    await assert.rejects(createCheckoutOrder(cart.user, cart.address, "quote-old", "FARM-FREE", before.quote_version),
      { code: "CHECKOUT_QUOTE_CHANGED" });
    const after = await quoteCheckout(cart.user, cart.address, "FARM-FREE");
    const order = await createCheckoutOrder(cart.user, cart.address, "quote-new", "FARM-FREE", after.quote_version);
    assert.equal(order.total_amount, "175.00");
    assert.equal((await createCheckoutOrder(cart.user, cart.address, "quote-new", "FARM-FREE", after.quote_version)).id, order.id);
    await pool.query("UPDATE seller_profiles SET delivery_fee=30 WHERE id=$1", [second.sellerId]);
    const { rows: [saved] } = await pool.query("SELECT delivery_fee,delivery_discount_amount,total_amount FROM seller_orders WHERE order_id=$1 AND seller_id=$2", [order.id, second.sellerId]);
    assert.deepEqual(saved, { delivery_fee: "25.00", delivery_discount_amount: "0.00", total_amount: "74.99" });
    const zero = await product("10");
    const zeroCart = await basket([zero]);
    await pool.query("INSERT INTO marketplace_coupons(code,kind,value,seller_id,active) VALUES ('FARM-ZERO','FIXED',5000,$1,true)", [zero.sellerId]);
    await assert.rejects(quoteCheckout(zeroCart.user, zeroCart.address, "FARM-ZERO"), { code: "COUPON_AMOUNT_UNSUPPORTED" });
    await pool.query("UPDATE marketplace_coupons SET active=false WHERE code='FARM-ZERO'");
    await assert.rejects(quoteCheckout(zeroCart.user, zeroCart.address, "FARM-ZERO"), { code: "COUPON_INACTIVE" });
  });

  await t.test("auth routes register safely and profile, fees and vouchers stay owner scoped", async () => {
    const person = { first_name: "Fixture", last_name: "Person", email: "shopper@example.test", password: "fixture-password", phone: "555-0100" };
    const register = body => request.post("/api/v1/auth/register").send(body);
    const customer = await register(person).expect(201);
    const bearer = response => "Bearer " + response.body.data.accessToken;
    assert.equal(customer.body.data.user.role, "CUSTOMER");
    await register(person).expect(409);
    await register({ ...person, email: "admin@example.test", account_type: "ADMIN" }).expect(422);
    await register({ ...person, email: "invalid@example.test", account_type: "SELLER" }).expect(422);
    const sellerRegistration = {
      ...person, email: "farm@example.test", account_type: "SELLER",
      store: { name: "Fixture Farm", location: "Fixture City", description: "Local produce" }
    };
    const farm = await register(sellerRegistration).expect(201);
    const other = await register({ ...sellerRegistration, email: "other-farm@example.test", store: { ...sellerRegistration.store, name: "Other Farm" } }).expect(201);
    assert.equal(farm.body.data.user.role, "SELLER");
    const sellerAuth = bearer(farm);
    const get = (path, auth) => request.get("/api/v1" + path).set("Authorization", auth);
    const patch = (path, auth, body) => request.patch("/api/v1" + path).set("Authorization", auth).send(body);
    const profile = await get("/seller/profile", sellerAuth).expect(200);
    assert.equal(profile.body.data.verification_status, "PENDING");
    await pool.query("ALTER TABLE seller_profiles ADD CONSTRAINT fixture_reject_store CHECK (store_name <> 'Rejected Store')");
    const rejectedEmail = "rollback@example.test";
    await register({ ...sellerRegistration, email: rejectedEmail, store: { ...sellerRegistration.store, name: "Rejected Store" } }).expect(500);
    assert.equal((await pool.query("SELECT id FROM users WHERE email=$1", [rejectedEmail])).rowCount, 0);
    const patchBody = { first_name: "New", last_name: "Name", phone: "", avatar_url: "https://example.test/img.webp" };
    await patch("/auth/me", bearer(customer), { ...patchBody, role: "ADMIN" }).expect(422);
    await patch("/auth/me", bearer(customer), { ...patchBody, avatar_url: "http://example.test/file" }).expect(422);
    await patch("/auth/me", bearer(customer), patchBody).expect(200);
    assert.equal((await get("/auth/me", bearer(customer)).expect(200)).body.data.avatar_url, patchBody.avatar_url);
    await patch("/seller/delivery-settings", bearer(customer), { delivery_fee: "12.00" }).expect(403);
    await patch("/seller/delivery-settings", sellerAuth, { delivery_fee: "-12.00" }).expect(422);
    await patch("/seller/delivery-settings", sellerAuth, { delivery_fee: "12.25" }).expect(200);
    assert.equal((await get("/seller/delivery-settings", bearer(other)).expect(200)).body.data.delivery_fee, "0.00");
    await pool.query("UPDATE seller_profiles SET verification_status='APPROVED' WHERE user_id=$1", [farm.body.data.user.id]);
    const voucher = { code: "FIXTURE-SHIP", title: "Free delivery", active: true, kind: "FREE_DELIVERY", value: 0, min_subtotal_cents: 0 };
    await request.post("/api/v1/seller/coupons").set("Authorization", sellerAuth).send(voucher).expect(201);
    await request.post("/api/v1/seller/coupons").set("Authorization", sellerAuth).send(voucher).expect(409);
    await patch("/seller/coupons/FIXTURE-SHIP/active", bearer(other), { active: false }).expect(404);
    await patch("/seller/coupons/FIXTURE-SHIP/active", sellerAuth, { active: false }).expect(200);

    const farmId = profile.body.data.id;
    const otherProfile = (await get("/seller/profile", bearer(other)).expect(200)).body.data;
    await pool.query("UPDATE seller_profiles SET verification_status='APPROVED' WHERE id=$1", [otherProfile.id]);
    const { rows: items } = await pool.query(
      `INSERT INTO products(seller_id,name,price,stock_quantity,unit,status,minimum_order_quantity)
       VALUES ($1,'Test produce',20,3,'kg','ACTIVE',1),($2,'Other produce',20,3,'kg','ACTIVE',1) RETURNING id`,
      [farmId, otherProfile.id]
    );
    const cart = await basket(items, customer.body.data.user.id);
    const order = await checkout(cart, "fulfillment-test", null);
    const { rows: sellerRows } = await pool.query("SELECT id, seller_id FROM seller_orders WHERE order_id=$1", [order.id]);
    const farmOrder = sellerRows.find(item => item.seller_id === farmId);
    const otherOrder = sellerRows.find(item => item.seller_id === otherProfile.id);
    const farmPath = "/seller/orders/" + farmOrder.id + "/status";
    await patch(farmPath, bearer(customer), { status: "PROCESSING" }).expect(403);
    await patch(farmPath, bearer(other), { status: "PROCESSING" }).expect(404);
    await patch(farmPath, sellerAuth, { status: "PROCESSING" }).expect(409);
    await pool.query("UPDATE orders SET status='CONFIRMED' WHERE id=$1", [order.id]);
    await pool.query("UPDATE seller_orders SET status='CONFIRMED' WHERE order_id=$1", [order.id]);
    await pool.query("UPDATE inventory_reservations SET status='CONFIRMED' WHERE order_id=$1", [order.id]);
    await pool.query("INSERT INTO payments(order_id,amount,status,payment_method) VALUES($1,$2,'PAID','MAYA')", [order.id, order.total_amount]);
    await patch(farmPath, sellerAuth, { status: "PROCESSING" }).expect(200);
    await patch(farmPath, sellerAuth, { status: "SHIPPED" }).expect(200);
    await patch(farmPath, sellerAuth, { status: "PROCESSING" }).expect(409);
    await patch(farmPath, sellerAuth, { status: "DELIVERED" }).expect(200);
    const detail = async () => (await get("/orders/" + order.id, bearer(customer)).expect(200)).body.data;
    const active = await detail();
    assert.equal(active.status, "PROCESSING");
    assert.equal(active.sellers.find(seller => seller.id === farmOrder.id).status, "DELIVERED");
    const otherPath = "/seller/orders/" + otherOrder.id + "/status";
    for (const status of ["PROCESSING", "SHIPPED", "DELIVERED"]) {
      await patch(otherPath, bearer(other), { status }).expect(200);
    }
    const completed = await detail();
    assert.equal(completed.status, "DELIVERED");
    assert(completed.history.some(change => change.status === "DELIVERED" && change.created_at));
  });

  await t.test("payment bridge redirects only to the configured frontend and preserves UUID references", async () => {
    const previousOrigin = process.env.MAYA_FRONTEND_RETURN_ORIGIN;
    process.env.MAYA_FRONTEND_RETURN_ORIGIN = "https://farm-fixture.example";
    try {
      const id = crypto.randomUUID();
      await request.get("/payment/cancel").query({ order_id: id, redirect: "https://untrusted.example" })
        .expect(303).expect("Location", "https://farm-fixture.example/payment/cancelled?order_id=" + id);
      await request.get("/payment/success").query({ order_id: "invalid" })
        .expect(303).expect("Location", "https://farm-fixture.example/payment/success");
      delete process.env.MAYA_FRONTEND_RETURN_ORIGIN;
      const fallback = await request.get("/payment/success")
        .query({ return_to: "https://untrusted.example" }).expect(200).expect("Cache-Control", "no-store");
      assert.match(fallback.text, /href="https:\/\/shop\.example\.test\/products">Continue shopping/);
      assert.doesNotMatch(fallback.text, /untrusted\.example/);
    } finally {
      if (previousOrigin === undefined) delete process.env.MAYA_FRONTEND_RETURN_ORIGIN;
      else process.env.MAYA_FRONTEND_RETURN_ORIGIN = previousOrigin;
    }
  });

  await t.test("administrator can approve a pending seller and other accounts cannot", async () => {
    const { createAdmin } = require("../src/scripts/createAdmin");
    const email = "administrator@example.test";
    const password = "isolated-admin-test-password";
    assert.equal(await createAdmin(email, password), email);
    await assert.rejects(createAdmin(email, "different-test-password"), /already registered/);
    const adminLogin = await request.post("/api/v1/auth/admin/login").send({ email, password })
      .expect(200).expect("Cache-Control", "no-store");
    assert.equal(adminLogin.body.data.user.role, "ADMIN");
    const auth = "Bearer " + adminLogin.body.data.accessToken;
    const seller = await request.post("/api/v1/auth/register").send({
      first_name: "Pending", last_name: "Seller", email: "pending-farm@example.test",
      password: "temporary-fixture-password", phone: "555-0199", account_type: "SELLER",
      store: { name: "Pending Farm", location: "Fixture City" }
    }).expect(201);
    const sellerAuth = "Bearer " + seller.body.data.accessToken;
    const sellerId = seller.body.data.user.id;
    await pool.query("UPDATE public.users SET is_verified = true WHERE id = $1", [sellerId]);
    const denied = await request.post("/api/v1/auth/admin/login")
      .send({ email: "pending-farm@example.test", password: "temporary-fixture-password" }).expect(403);
    assert.equal(denied.body.error.code, "ADMIN_ACCESS_REQUIRED");
    assert.equal((await pool.query("SELECT COUNT(*)::int AS sessions FROM public.refresh_tokens WHERE user_id = $1", [sellerId]))
      .rows[0].sessions, 1);
    const list = "/api/v1/admin/sellers";
    await request.get(list).expect(401);
    await request.get(list).set("Authorization", sellerAuth).expect(403);
    const pending = await request.get(list).set("Authorization", auth).expect(200).expect("Cache-Control", "no-store");
    const item = pending.body.data.find(profile => profile.email === "pending-farm@example.test");
    assert.equal(item.store_name, "Pending Farm");
    const before = await request.get("/api/v1/seller/profile").set("Authorization", sellerAuth).expect(200);
    assert.equal(before.body.data.verification_status, "PENDING");
    await request.get(list + "?status=VERIFIED").set("Authorization", auth).expect(422);
    const approve = list + "/" + item.id + "/approve";
    await request.patch(approve).set("Authorization", sellerAuth).expect(403);
    await request.patch(list + "/bad-id/approve").set("Authorization", auth).expect(422);
    const updated = await request.patch(approve).set("Authorization", auth).expect(200);
    assert.equal(updated.body.data.verification_status, "APPROVED");
    const profile = await request.get("/api/v1/seller/profile").set("Authorization", sellerAuth).expect(200);
    assert.equal(profile.body.data.verification_status, "APPROVED");
    const remaining = await request.get(list).set("Authorization", auth).expect(200);
    assert(!remaining.body.data.some(profile => profile.id === item.id));
    const approved = await request.get(list + "?status=APPROVED").set("Authorization", auth).expect(200);
    assert(approved.body.data.some(profile => profile.id === item.id));
    await request.patch(approve).set("Authorization", auth).expect(409);
  });
});
