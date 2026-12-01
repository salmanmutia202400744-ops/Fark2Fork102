const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const fixture = process.env.FARM2FORK_PAYMENT_TEST_URL;

test("Maya session recovery with real PostgreSQL locks and isolated provider replies", { skip: !fixture, timeout: 30000 }, async t => {
  const url = new URL(fixture);
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.pathname, /^\/farm2fork_test_[a-z0-9_]+$/);
  assert.equal(url.searchParams.get("sslmode"), "disable");
  Object.assign(process.env, {
    DATABASE_URL: fixture,
    JWT_SECRET: "local-test-placeholder-access-00000000",
    JWT_REFRESH_SECRET: "local-test-placeholder-refresh-0000000",
    MAYA_ENV: "sandbox",
    MAYA_BASE_URL: "https://pg-sandbox.paymaya.com",
    MAYA_PUBLIC_KEY: "pk-isolated-fixture",
    MAYA_SECRET_KEY: "sk-isolated-fixture",
    MAYA_FRONTEND_RETURN_ORIGIN: "https://fixture.example.test"
  });

  const { pool } = require("../src/config/database");
  const { createCheckoutOrder } = require("../src/services/checkoutService");
  const { startMayaPayment } = require("../src/services/paymentService");
  const { getPaymentSession } = require("../src/services/paymentSessionService");
  t.after(() => pool.end());
  const { rows: [identity] } = await pool.query("SELECT current_database() AS name, to_regclass('public.orders') AS existing");
  assert.match(identity.name, /^farm2fork_test_/);
  assert.equal(identity.existing, null, "Use a fresh disposable fixture database.");
  for (const file of [
    "fixtures/checkout-test-schema.sql",
    "../database/migrations/20261130_marketplace_coupons.sql",
    "../database/migrations/20261202_seller_checkout_profiles.sql"
  ]) {
    await pool.query(fs.readFileSync(path.join(__dirname, file), "utf8"));
  }
  await pool.query(`
    ALTER TABLE public.payments ADD COLUMN provider_session_id text,
      ADD COLUMN checkout_url text, ADD COLUMN expires_at timestamptz,
      ADD COLUMN provider_reference text, ADD COLUMN paid_at timestamptz,
      ADD COLUMN updated_at timestamptz DEFAULT now();
    ALTER TABLE public.inventory_reservations ADD COLUMN updated_at timestamptz DEFAULT now();
    ALTER TABLE public.seller_orders ADD COLUMN updated_at timestamptz DEFAULT now();
    ALTER TABLE public.inventory_transactions ADD COLUMN created_at timestamptz DEFAULT now();
    CREATE TABLE public.maya_payment_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), order_id uuid NOT NULL,
      status text NOT NULL, provider_session_id text, error_message text, updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE public.inventory_cleanup_settings (id integer PRIMARY KEY, safe_from timestamptz NOT NULL);
    INSERT INTO public.inventory_cleanup_settings VALUES (1, '2026-01-01');
    CREATE TABLE public.order_status_history (order_id uuid NOT NULL, old_status text, new_status text, changed_by uuid, notes text);
  `);

  const hosted = "https://payments-web-sandbox.maya.ph/v2/checkout";
  const sessions = new Map();
  let creates = 0;
  t.mock.method(globalThis, "fetch", async (value, options) => {
    const target = new URL(value);
    assert.equal(target.origin, "https://pg-sandbox.paymaya.com");
    if (options.method === "POST") {
      assert.equal(target.pathname, "/checkout/v1/checkouts");
      const request = JSON.parse(options.body);
      const id = randomUUID();
      creates++;
      sessions.set(request.requestReferenceNumber, {
        id, requestReferenceNumber: request.requestReferenceNumber, amount: request.totalAmount.value,
        currency: "PHP", status: "PENDING_TOKEN", isPaid: false
      });
      return new Response(JSON.stringify({ checkoutId: id, redirectUrl: hosted }));
    }
    const id = target.pathname.split("/").at(-1);
    assert.equal(options.method, "GET");
    const current = [...sessions.values()].find(payment => payment.id === id);
    assert(current);
    return new Response(JSON.stringify(current));
  });

  async function fixtureOrder(withDeliveryVoucher = false) {
    const user = randomUUID();
    const { rows: [seller] } = await pool.query("INSERT INTO public.seller_profiles (store_name,verification_status) VALUES ('Fixture','APPROVED') RETURNING id");
    const { rows: [product] } = await pool.query(
      "INSERT INTO public.products (seller_id,name,price,stock_quantity,unit,status,minimum_order_quantity) VALUES ($1,'Fixture item',279.96,5,'kg','ACTIVE',1) RETURNING id", [seller.id]
    );
    const { rows: [address] } = await pool.query("INSERT INTO public.addresses (user_id) VALUES ($1) RETURNING id", [user]);
    const { rows: [cart] } = await pool.query("INSERT INTO public.carts (user_id) VALUES ($1) RETURNING id", [user]);
    await pool.query("INSERT INTO public.cart_items (cart_id,product_id,quantity) VALUES ($1,$2,1)", [cart.id, product.id]);
    let code = null;
    if (withDeliveryVoucher) {
      code = "MAYA-FIXTURE";
      await pool.query("UPDATE public.seller_profiles SET delivery_fee=50 WHERE id=$1", [seller.id]);
      await pool.query("INSERT INTO public.marketplace_coupons(code,kind,value,seller_id,active) VALUES($1,'DELIVERY_DISCOUNT',2000,$2,true)", [code, seller.id]);
    }
    const order = await createCheckoutOrder(user, address.id, "fixture-checkout", code);
    const replay = await createCheckoutOrder(user, address.id, "fixture-checkout", code);
    assert.equal(order.id, replay.id);
    return { user, order: order.id, product: product.id };
  }

  async function inventory(id, product) {
    const { rows: [row] } = await pool.query(`
      SELECT p.stock_quantity,
        (SELECT COUNT(*) FROM public.inventory_transactions WHERE reference_id=$1 AND transaction_type='ORDER') AS debits,
        (SELECT COUNT(*) FROM public.inventory_transactions WHERE reference_id=$1 AND transaction_type='ADJUSTMENT') AS restores,
        (SELECT status FROM public.inventory_reservations WHERE order_id=$1) AS reservation
      FROM public.products p WHERE id=$2`, [id, product]);
    return row;
  }

  await t.test("one payable session under concurrent requests; paid replay leaves stock debited once", async () => {
    const { user, order, product } = await fixtureOrder(true);
    const before = creates;
    const attempts = await Promise.allSettled([startMayaPayment(user, order), startMayaPayment(user, order)]);
    assert(attempts.some(result => result.status === "fulfilled"));
    assert.equal(creates - before, 1);
    const resumed = await startMayaPayment(user, order);
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.checkout_url, hosted);
    const maya = sessions.get(order);
    assert.equal(maya.amount, 309.96);
    maya.status = "PAYMENT_SUCCESS";
    maya.isPaid = true;
    const states = await Promise.all([getPaymentSession(user, order), getPaymentSession(user, order)]);
    assert(states.every(state => state.state === "PAID" && state.order_status === "CONFIRMED"));
    assert.deepEqual(await inventory(order, product), { stock_quantity: 4, debits: "1", restores: "0", reservation: "CONFIRMED" });
    assert.equal(creates - before, 1);
  });

  await t.test("verified expiry restores stock once and blocks another session on the old order", async () => {
    const { user, order, product } = await fixtureOrder();
    await startMayaPayment(user, order);
    const before = creates;
    sessions.get(order).status = "PAYMENT_EXPIRED";
    const states = await Promise.all([getPaymentSession(user, order), getPaymentSession(user, order)]);
    assert(states.every(state => state.state === "EXPIRED" && state.can_reorder));
    await assert.rejects(startMayaPayment(user, order), { code: "PAYMENT_ACTION_REQUIRED" });
    assert.deepEqual(await inventory(order, product), { stock_quantity: 5, debits: "1", restores: "1", reservation: "RELEASED" });
    assert.equal(creates, before);
  });
});
