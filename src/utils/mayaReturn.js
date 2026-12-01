const orderIdFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function frontendReturnOrigin(value = process.env.MAYA_FRONTEND_RETURN_ORIGIN) {
  if (!value) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("MAYA_FRONTEND_RETURN_ORIGIN must be an HTTPS origin.");
  }
  return url.origin;
}

function returnUrl(origin, result, orderId) {
  const url = new URL(origin.replace(/\/+$/, "") + "/payment/" + result);
  if (typeof orderId === "string" && orderIdFormat.test(orderId)) url.searchParams.set("order_id", orderId);
  return url.href;
}

module.exports = { frontendReturnOrigin, returnUrl };
