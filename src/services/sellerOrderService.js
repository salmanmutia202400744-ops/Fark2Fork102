
const { pool } = require("../config/database");
const repository = require("../repositories/sellerOrderRepository");
const ApiError = require("../utils/ApiError");

// ============================================
// FULFILLMENT CONFIGURATION
// ============================================

const TRANSITIONS = Object.freeze({
  CONFIRMED: "PROCESSING",
  PROCESSING: "SHIPPED",
  SHIPPED: "DELIVERED"
});

const FULFILLMENT_STATUSES = Object.freeze([
  "CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED"
]);

const ALLOWED_TARGETS = Object.freeze([
  "PROCESSING",
  "SHIPPED",
  "DELIVERED"
]);

// ============================================
// SELLER PROFILE
// ============================================

async function getSellerProfileId(userId) {
  const sellerId =
    await repository.findSellerProfileId(userId);

  if (!sellerId) {
    throw new ApiError(
      404,
      "SELLER_PROFILE_NOT_FOUND",
      "Seller profile not found for this account."
    );
  }

  return sellerId;
}

// ============================================
// PARENT ORDER STATUS CALCULATION
// ============================================

function deriveParentStatus(statuses) {
  if (
    !Array.isArray(statuses) ||
    statuses.length === 0
  ) {
    throw new ApiError(
      409,
      "ORDER_REVIEW_REQUIRED",
      "The order has no seller fulfillment records."
    );
  }

  const unsupported = statuses.some(
    status => !FULFILLMENT_STATUSES.includes(status)
  );

  if (unsupported) {
    throw new ApiError(
      409,
      "ORDER_REVIEW_REQUIRED",
      "The order contains seller statuses requiring manual review."
    );
  }

  // Every seller must have delivered.
  if (
    statuses.every(
      status => status === "DELIVERED"
    )
  ) {
    return "DELIVERED";
  }

  // Every seller must have dispatched or delivered.
  if (
    statuses.every(
      status =>
        status === "SHIPPED" ||
        status === "DELIVERED"
    )
  ) {
    return "SHIPPED";
  }

  // At least one seller has started fulfillment.
  if (
    statuses.some(
      status =>
        status === "PROCESSING" ||
        status === "SHIPPED" ||
        status === "DELIVERED"
    )
  ) {
    return "PROCESSING";
  }

  return "CONFIRMED";
}

// ============================================
// LIST SELLER ORDERS
// ============================================

async function getSellerOrders(
  userId,
  page = 1,
  limit = 10
) {
  const sellerId =
    await getSellerProfileId(userId);

  const offset = (page - 1) * limit;

  const [orders, total] = await Promise.all([
    repository.findSellerOrders(
      sellerId,
      limit,
      offset
    ),

    repository.countSellerOrders(sellerId)
  ]);

  return {
    orders,

    pagination: {
      page,
      limit,
      total,
      total_pages: Math.ceil(total / limit)
    }
  };
}

// ============================================
// SELLER ORDER DETAILS
// ============================================

async function getSellerOrderDetails(
  sellerOrderId,
  userId
) {
  const sellerId =
    await getSellerProfileId(userId);

  const order =
    await repository.findSellerOrder(
      sellerOrderId,
      sellerId
    );

  if (!order) {
    throw new ApiError(
      404,
      "SELLER_ORDER_NOT_FOUND",
      "Seller order not found."
    );
  }

  const items =
    await repository.findSellerOrderItems(
      sellerOrderId,
      sellerId
    );

  return {
    ...order,
    items
  };
}

// ============================================
// SELLER ORDER STATUS
// ============================================

async function getSellerOrderStatus(
  sellerOrderId,
  userId
) {
  const sellerId =
    await getSellerProfileId(userId);

  const order =
    await repository.findSellerOrder(
      sellerOrderId,
      sellerId
    );

  if (!order) {
    throw new ApiError(
      404,
      "SELLER_ORDER_NOT_FOUND",
      "Seller order not found."
    );
  }

  return {
    id: order.id,
    order_id: order.order_id,
    order_number: order.order_number,

    seller_order_status:
      order.seller_order_status,

    order_status: order.order_status,
    fulfillment_eligible: order.fulfillment_eligible,
    created_at: order.created_at,
    updated_at: order.updated_at
  };
}

// ============================================
// UPDATE SELLER FULFILLMENT STATUS
// ============================================

async function updateStatus(
  sellerOrderId,
  userId,
  nextStatus
) {
  if (
    !ALLOWED_TARGETS.includes(nextStatus)
  ) {
    throw new ApiError(
      400,
      "INVALID_SELLER_STATUS",
      "Sellers may only request PROCESSING, SHIPPED or DELIVERED."
    );
  }

  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    // Resolve the authenticated seller.
    const sellerId =
      await repository.findSellerProfileId(
        userId,
        client
      );

    if (!sellerId) {
      throw new ApiError(
        404,
        "SELLER_PROFILE_NOT_FOUND",
        "Seller profile not found."
      );
    }

    // Find the parent order while enforcing ownership.
    const lookup = await client.query(
      `SELECT order_id
       FROM public.seller_orders
       WHERE id = $1
         AND seller_id = $2`,
      [sellerOrderId, sellerId]
    );

    if (!lookup.rowCount) {
      throw new ApiError(
        404,
        "SELLER_ORDER_NOT_FOUND",
        "Seller order not found."
      );
    }

    const orderId = lookup.rows[0].order_id;

    // Always lock the parent before seller orders.
    const parentResult = await client.query(
      `SELECT
          id,
          order_number,
          status,
          total_amount

       FROM public.orders

       WHERE id = $1

       FOR UPDATE`,
      [orderId]
    );

    if (!parentResult.rowCount) {
      throw new ApiError(
        404,
        "ORDER_NOT_FOUND",
        "Parent order not found."
      );
    }

    const parent = parentResult.rows[0];

    if (
      !FULFILLMENT_STATUSES.includes(
        parent.status
      )
    ) {
      throw new ApiError(
        409,
        "ORDER_NOT_READY",
        "The parent order is not eligible for fulfillment."
      );
    }

    // Require independently verified payment.
    const paymentResult = await client.query(
      `SELECT
         EXISTS (
           SELECT 1
           FROM public.payments
           WHERE order_id = $1
             AND payment_method = 'MAYA'
             AND status = 'PAID'
             AND amount = $2
         ) AS is_paid,

         EXISTS (
           SELECT 1
           FROM public.payments
           WHERE order_id = $1
             AND status IN (
               'REFUNDED',
               'CANCELLED'
             )
         ) AS has_reversal`,

      [orderId, parent.total_amount]
    );

    const payment = paymentResult.rows[0];

    if (
      !payment.is_paid ||
      payment.has_reversal
    ) {
      throw new ApiError(
        409,
        "PAYMENT_NOT_VERIFIED",
        "Verified payment is required before fulfillment."
      );
    }

    // Require confirmed inventory reservations.
    const reservationResult =
      await client.query(
        `SELECT
           COUNT(*)::integer AS total,

           COUNT(*) FILTER (
             WHERE status = 'CONFIRMED'
           )::integer AS confirmed

         FROM public.inventory_reservations

         WHERE order_id = $1`,

        [orderId]
      );

    const reservations =
      reservationResult.rows[0];

    if (
      reservations.total === 0 ||
      reservations.total !==
        reservations.confirmed
    ) {
      throw new ApiError(
        409,
        "INVENTORY_NOT_CONFIRMED",
        "Inventory reservations must be confirmed before fulfillment."
      );
    }

    // Lock every seller order belonging to the parent.
    const sellerOrdersResult =
      await client.query(
        `SELECT
            id,
            order_id,
            seller_id,
            status,
            updated_at

         FROM public.seller_orders

         WHERE order_id = $1

         ORDER BY id

         FOR UPDATE`,

        [orderId]
      );

    const sellerOrders =
      sellerOrdersResult.rows;

    const sellerOrder =
      sellerOrders.find(
        order =>
          order.id === sellerOrderId &&
          order.seller_id === sellerId
      );

    if (!sellerOrder) {
      throw new ApiError(
        404,
        "SELLER_ORDER_NOT_FOUND",
        "Seller order not found."
      );
    }

    const currentStatus =
      sellerOrder.status;

    const alreadyUpdated =
      currentStatus === nextStatus;

    // Prevent skipping stages or moving backwards.
    if (
      !alreadyUpdated &&
      TRANSITIONS[currentStatus] !== nextStatus
    ) {
      throw new ApiError(
        409,
        "INVALID_STATUS_TRANSITION",
        `Cannot change ${currentStatus} to ${nextStatus}.`
      );
    }

    // Compute resulting parent state before changes.
    const resultingStatuses =
      sellerOrders.map(order =>
        order.id === sellerOrderId
          ? nextStatus
          : order.status
      );

    const parentStatus =
      deriveParentStatus(resultingStatuses);

    let updated = sellerOrder;

    // Repeated requests do not update the seller twice.
    if (!alreadyUpdated) {
      updated =
        await repository.updateSellerOrderStatus(
          client,
          sellerOrderId,
          sellerId,
          nextStatus
        );

      if (!updated) {
        throw new Error(
          "Seller order update failed."
        );
      }
    }

    // Synchronize the customer-facing order.
    const parentChanged =
      parent.status !== parentStatus;

    if (parentChanged) {
      const parentUpdate =
        await client.query(
          `UPDATE public.orders
           SET
             status = $1::order_status,
             updated_at = NOW()
           WHERE id = $2
           RETURNING id, status`,

          [parentStatus, orderId]
        );

      if (parentUpdate.rowCount !== 1) {
        throw new Error(
          "Parent order synchronization failed."
        );
      }

      // Record the customer-visible status change.
      await client.query(
        `INSERT INTO public.order_status_history (
           order_id,
           old_status,
           new_status,
           notes
         )
         VALUES (
           $1,
           $2::order_status,
           $3::order_status,
           $4
         )`,

        [
          orderId,

          parent.status,

          parentStatus,

          `Parent order synchronized after seller fulfillment: ${nextStatus}.`
        ]
      );
    }

    await client.query("COMMIT");

    return {
      ...updated,

      order_number:
        parent.order_number,

      previous_status:
        currentStatus,

      seller_order_status:
        nextStatus,

      previous_order_status:
        parent.status,

      order_status:
        parentStatus,

      payment_status:
        "PAID",

      already_updated:
        alreadyUpdated,

      parent_status_changed:
        parentChanged,

      fulfillment_summary: {
        total_seller_orders:
          resultingStatuses.length,

        confirmed:
          resultingStatuses.filter(
            status => status === "CONFIRMED"
          ).length,

        processing:
          resultingStatuses.filter(
            status => status === "PROCESSING"
          ).length,

        shipped:
          resultingStatuses.filter(
            status => status === "SHIPPED"
          ).length,

        delivered:
          resultingStatuses.filter(
            status => status === "DELIVERED"
          ).length
      },

      ai_used: false
    };

  } catch (error) {
    try {
      await client.query("ROLLBACK");

    } catch (rollbackError) {
      console.error(
        "Seller fulfillment rollback failed:",
        rollbackError.message
      );
    }

    throw error;

  } finally {
    client.release();
  }
}

// ============================================
// EXPORTS
// ============================================

module.exports = {
  deriveParentStatus,
  getSellerOrders,
  getSellerOrderDetails,
  getSellerOrderStatus,
  updateStatus
};
