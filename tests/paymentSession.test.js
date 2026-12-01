const test = require("node:test");
const assert = require("node:assert/strict");
const database = require("../src/config/database");
const maya = require("../src/services/mayaService");
const verification = require("../src/services/paymentVerificationService");
const recovery = require("../src/services/paymentRecoveryService");

const orderId = "ca000000-0000-4000-8000-000000000001";
const customer = "ca000000-0000-4000-8000-000000000002";
const providerId = "ca000000-0000-4000-8000-000000000003";
const hosted = "https://payments-web-sandbox.paymaya.com/v2/checkout";
let state;
let queue;

database.withTransaction = async callback => {
  const previous = queue;
  let release;
  queue = new Promise(resolve => { release = resolve; });
  await previous;
  try { return await callback({ query }); } finally { release(); }
};
database.pool.query = async (...args) => query(...args);
maya.createMayaCheckout = async order => {
  assert.equal(order.id, orderId);
  state.creates++;
  if (state.createFailure) throw new Error("Lost response");
  if (state.waitForCreate) await state.waitForCreate;
  return { checkoutId: providerId, redirectUrl: hosted };
};

const sessions = require("../src/services/paymentSessionService");
const { startMayaPayment } = require("../src/services/paymentService");

function query(sql, params) {
  if (sql.includes("FROM public.orders")) {
    assert.match(sql, /customer_id = \$2 FOR UPDATE/);
    return result(params[0] === orderId && params[1] === customer ? [state.order] : []);
  }
  if (sql.includes("FROM public.payments")) return result(state.payments.map(payment => ({ ...payment })));
  if (sql.includes("FROM public.maya_payment_attempts")) return result(state.attempts.map(attempt => ({ ...attempt })));
  if (sql.includes("FROM public.inventory_reservations")) return result([{ total: state.reservations, available: state.available }]);
  if (sql.includes("INSERT INTO public.maya_payment_attempts")) {
    state.attempts.push({ id: "attempt", status: "STARTED", in_flight: true });
    return result([]);
  }
  if (sql.includes("INSERT INTO public.payments")) {
    state.payments.push({ id: "payment", order_id: params[0], amount: params[1], provider_session_id: params[2],
      checkout_url: params[3], status: "PENDING", payment_method: "MAYA", link_current: true });
    return result(state.payments);
  }
  if (sql.includes("UPDATE public.maya_payment_attempts")) {
    const attempt = state.attempts[0];
    if (sql.includes("SESSION_CREATED")) Object.assign(attempt, { status: "SESSION_CREATED", provider_session_id: params[1] });
    else attempt.status = "UNKNOWN";
    return { rows: [], rowCount: 1 };
  }
  throw new Error("Unexpected SQL in isolated test");
}
const result = rows => ({ rows, rowCount: rows.length });
const check = () => sessions.getPaymentSession(customer, orderId);
const start = () => startMayaPayment(customer, orderId);

function provider(status, paid = false) {
  return { id: providerId, requestReferenceNumber: orderId, amount: 279.96, currency: "PHP", status, isPaid: paid };
}
function saved() {
  state.payments.push({ id: "payment", order_id: orderId, amount: "279.96", provider_session_id: providerId,
    checkout_url: hosted, status: "PENDING", payment_method: "MAYA", link_current: true });
  state.attempts.push({ id: "attempt", status: "SESSION_CREATED", provider_session_id: providerId });
}

test.beforeEach(() => {
  state = { creates: 0, order: { id: orderId, order_number: "F2F-FIXTURE", status: "PENDING", total_amount: "279.96" },
    payments: [], attempts: [], reservations: 2, available: 2 };
  queue = Promise.resolve();
});

test("status lookup does not create; first launch creates and interrupted launch resumes same session", async t => {
  t.mock.method(verification, "retrieveMayaPayment", async () => provider("PENDING_TOKEN"));
  assert.equal((await check()).state, "NOT_STARTED");
  assert.equal(state.creates, 0);
  const first = await start();
  const second = await start();
  assert.equal(first.resumed, false);
  assert.equal(second.resumed, true);
  assert.equal(second.checkout_url, first.checkout_url);
  assert.equal(second.provider_session_id, first.provider_session_id);
  assert.equal(state.creates, 1);
  assert.equal(state.payments.length, 1);
  assert.equal(state.reservations, 2);
});

test("concurrent start sees the committed claim; only one provider creation", async t => {
  t.mock.method(verification, "retrieveMayaPayment", async () => provider("PENDING_TOKEN"));
  let release;
  state.waitForCreate = new Promise(resolve => { release = resolve; });
  const first = start();
  try {
    await assert.rejects(start(), error => error.code === "PAYMENT_ACTION_REQUIRED" && error.details.state === "AWAITING_CONFIRMATION");
  } finally { release(); }
  await first;
  assert.equal(state.creates, 1);
});

test("a lost Create Checkout response leaves the order reserved with no second creation", async () => {
  state.createFailure = true;
  await assert.rejects(start(), { code: "PAYMENT_PROVIDER_UNAVAILABLE" });
  assert.equal(state.attempts[0].status, "UNKNOWN");
  assert.equal((await check()).state, "REVIEW_REQUIRED");
  await assert.rejects(start(), { code: "PAYMENT_ACTION_REQUIRED" });
  assert.equal(state.creates, 1);
  assert.equal(state.reservations, 2);
});

test("only the owner can inspect or launch payment", async () => {
  saved();
  await assert.rejects(sessions.getPaymentSession("somebody-else", orderId), { status: 404 });
  await assert.rejects(startMayaPayment("somebody-else", orderId), { status: 404 });
  assert.equal(state.creates, 0);
});

test("processing, unknown, wrong amount, stale reservation and hostile URL have no checkout URL", async t => {
  saved();
  let current = provider("PAYMENT_PROCESSING");
  t.mock.method(verification, "retrieveMayaPayment", async () => current);
  for (const [change, expected] of [
    [() => {}, "AWAITING_CONFIRMATION"],
    [() => { current = provider("PENDING_PAYMENT"); }, "AWAITING_CONFIRMATION"],
    [() => { current = provider("UNRECOGNIZED"); }, "REVIEW_REQUIRED"],
    [() => { current = { ...provider("PENDING_TOKEN"), amount: 1 }; }, "REVIEW_REQUIRED"],
    [() => { current = provider("PENDING_TOKEN"); state.available = 0; }, "AWAITING_CONFIRMATION"],
    [() => { state.available = 2; state.payments[0].checkout_url = "https://example.test/checkout"; }, "AWAITING_CONFIRMATION"],
    [() => { state.payments[0].checkout_url = hosted; state.payments[0].link_current = false; }, "AWAITING_CONFIRMATION"]
  ]) {
    change();
    const value = await check();
    assert.equal(value.state, expected);
    assert.equal(value.checkout_url, undefined);
  }
  assert.equal(state.creates, 0);
});

test("a provider outage returns 503 without releasing reservations", async t => {
  saved();
  t.mock.method(verification, "retrieveMayaPayment", async () => { throw Object.assign(new Error("Maya unavailable"), { code: "MAYA_RETRIEVAL_FAILED" }); });
  await assert.rejects(check(), { status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" });
  await assert.rejects(start(), { status: 503 });
  assert.equal(state.creates, 0);
  assert.equal(state.reservations, 2);
});

test("verified success goes through locked confirmation and hides the hosted URL", async t => {
  saved();
  t.mock.method(verification, "retrieveMayaPayment", async () => provider("PAYMENT_SUCCESS", true));
  const confirm = t.mock.method(verification, "verifyOrderPayment", async () => ({ verified: true, order_status: "CONFIRMED", amount: 279.96 }));
  const value = await check();
  assert.equal(value.state, "PAID");
  assert.equal(value.order_status, "CONFIRMED");
  assert.equal(value.checkout_url, undefined);
  assert.equal(confirm.mock.calls.length, 1);
  assert.equal(state.creates, 0);
});

test("terminal provider states permit a new cart only after existing recovery succeeds", async t => {
  saved();
  let current;
  t.mock.method(verification, "retrieveMayaPayment", async () => provider(current));
  const recover = t.mock.method(recovery, "recoverOrderPayment", async () => ({ recovered: true, order_status: "CANCELLED", provider_status: current }));
  for (const expected of ["EXPIRED", "CANCELLED", "FAILED"]) {
    current = "PAYMENT_" + expected;
    const value = await check();
    assert.equal(value.state, expected);
    assert.equal(value.can_reorder, true);
    assert.equal(value.checkout_url, undefined);
  }
  recover.mock.mockImplementation(async () => ({ recovered: false }));
  assert.equal((await check()).state, "REVIEW_REQUIRED");
  assert.equal(state.creates, 0);
});
