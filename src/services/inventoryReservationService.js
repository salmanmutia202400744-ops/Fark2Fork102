
const database =
  require("../config/database");

// ============================================
// EXPIRE AN UNPAID ORDER SAFELY
// ============================================

async function expireOneOrder(orderId) {
  return database.withTransaction(
    async (client) => {

      const orderResult =
        await client.query(
          `SELECT
              id,
              status,
              created_at,
              customer_id

           FROM public.orders

           WHERE id = $1

           FOR UPDATE`,

          [orderId]
        );

      if (!orderResult.rowCount) {
        return {
          result: "NOT_FOUND"
        };
      }

      const order =
        orderResult.rows[0];

      if (order.status !== "PENDING") {
        return {
          result: "NOT_PENDING"
        };
      }

      // Preserve legacy-order safety cutoff.

      const cutoff =
        await client.query(
          `SELECT safe_from

           FROM public.inventory_cleanup_settings

           WHERE id = 1`
        );

      if (
        !cutoff.rowCount ||

        new Date(order.created_at) <
          new Date(cutoff.rows[0].safe_from)
      ) {
        return {
          result:
            "LEGACY_REVIEW_REQUIRED"
        };
      }

      // Any recorded payment activity blocks
      // ordinary automatic inventory release.

      const paymentActivity =
        await client.query(
          `SELECT

              EXISTS (
                SELECT 1
                FROM public.maya_payment_attempts
                WHERE order_id = $1
              ) AS has_attempt,

              EXISTS (
                SELECT 1
                FROM public.payments
                WHERE order_id = $1
              ) AS has_payment`,

          [orderId]
        );

      const activity =
        paymentActivity.rows[0];

      if (
        activity.has_attempt ||
        activity.has_payment
      ) {
        return {
          result:
            "PAYMENT_REVIEW_REQUIRED"
        };
      }

      // Lock seller orders before reservations.

      const sellers =
        await client.query(
          `SELECT id, status

           FROM public.seller_orders

           WHERE order_id = $1

           ORDER BY id

           FOR UPDATE`,

          [orderId]
        );

      if (
        !sellers.rowCount ||

        !sellers.rows.every(
          seller =>
            seller.status === "PENDING"
        )
      ) {
        return {
          result:
            "SELLER_ORDER_REVIEW_REQUIRED"
        };
      }

      // Lock all reservations to detect
      // inconsistent reservation states.

      const reservations =
        await client.query(
          `SELECT
              id,
              product_id,
              quantity,
              status,

              expires_at <= NOW()
                AS is_expired

           FROM public.inventory_reservations

           WHERE order_id = $1

           ORDER BY product_id, id

           FOR UPDATE`,

          [orderId]
        );

      if (!reservations.rowCount) {
        return {
          result:
            "NO_ACTIVE_RESERVATIONS"
        };
      }

      if (
        !reservations.rows.every(
          row => row.status === "ACTIVE"
        )
      ) {
        return {
          result:
            "RESERVATION_REVIEW_REQUIRED"
        };
      }

      if (
        !reservations.rows.every(
          row => row.is_expired === true
        )
      ) {
        return {
          result: "NOT_EXPIRED"
        };
      }

      // Lock products in deterministic order.

      const productIds = [
        ...new Set(
          reservations.rows.map(
            row => row.product_id
          )
        )
      ].sort();

      const products =
        await client.query(
          `SELECT
              id,
              stock_quantity

           FROM public.products

           WHERE id = ANY($1::uuid[])

           ORDER BY id

           FOR UPDATE`,

          [productIds]
        );

      if (
        products.rowCount !== productIds.length
      ) {
        throw new Error(
          "Cannot restore stock: product missing."
        );
      }

      // Change reservations before restoring stock.

      const released =
        await client.query(
          `UPDATE public.inventory_reservations

           SET
              status = 'EXPIRED',

              updated_at = NOW()

           WHERE order_id = $1

             AND status = 'ACTIVE'

             AND expires_at <= NOW()

           RETURNING
              product_id,
              quantity`,

          [orderId]
        );

      if (
        released.rowCount !==
          reservations.rowCount
      ) {
        throw new Error(
          "Reservation expiration count mismatch."
        );
      }

      // Restore each reserved quantity.

      const stock = new Map(
        products.rows.map(
          product => [
            product.id,

            Number(
              product.stock_quantity
            )
          ]
        )
      );

      for (const item of released.rows) {
        const previous =
          stock.get(item.product_id);

        const quantity =
          Number(item.quantity);

        const next =
          previous + quantity;

        if (
          !Number.isSafeInteger(next) ||
          next > 2147483647
        ) {
          throw new Error(
            "Restored stock exceeds supported range."
          );
        }

        await client.query(
          `UPDATE public.products

           SET
              stock_quantity = $2,

              updated_at = NOW()

           WHERE id = $1`,

          [
            item.product_id,
            next
          ]
        );

        // Audit the stock restoration.

        await client.query(
          `INSERT INTO public.inventory_transactions (
              product_id,
              user_id,
              transaction_type,
              quantity,
              previous_quantity,
              new_quantity,
              reference_id,
              notes
           )

           VALUES (
              $1,
              NULL,
              'ADJUSTMENT',
              $2,
              $3,
              $4,
              $5,
              $6
           )`,

          [
            item.product_id,
            quantity,
            previous,
            next,
            orderId,

            "Automatic restoration of expired unpaid order reservation."
          ]
        );

        stock.set(
          item.product_id,
          next
        );
      }

      // Cancel seller orders.

      const cancelledSellers =
        await client.query(
          `UPDATE public.seller_orders

           SET
              status = 'CANCELLED',

              updated_at = NOW()

           WHERE order_id = $1
             AND status = 'PENDING'

           RETURNING id`,

          [orderId]
        );

      if (
        cancelledSellers.rowCount !==
          sellers.rowCount
      ) {
        throw new Error(
          "Seller order cancellation count mismatch."
        );
      }

      // Cancel the parent order.

      const cancelledOrder =
        await client.query(
          `UPDATE public.orders

           SET
              status = 'CANCELLED',

              updated_at = NOW()

           WHERE id = $1
             AND status = 'PENDING'

           RETURNING id`,

          [orderId]
        );

      if (
        cancelledOrder.rowCount !== 1
      ) {
        throw new Error(
          "Order cancellation failed."
        );
      }

      // Record cancellation history.

      await client.query(
        `INSERT INTO public.order_status_history (
            order_id,
            old_status,
            new_status,
            changed_by,
            notes
         )

         VALUES (
            $1,
            'PENDING',
            'CANCELLED',
            NULL,
            $2
         )`,

        [
          orderId,

          "Unpaid order expired without Maya payment activity."
        ]
      );

      return {
        result: "EXPIRED",

        orderId,

        reservationsRestored:
          released.rowCount
      };
    }
  );
}

// ============================================
// FIND EXPIRED UNPAID ORDERS
// ============================================

async function cleanupExpiredReservations(
  limit = 50
) {
  const safeLimit =
    Number.isSafeInteger(limit)

      ? Math.min(
          Math.max(limit, 1),
          100
        )

      : 50;

  const candidates =
    await database.query(
      `SELECT DISTINCT ir.order_id

       FROM public.inventory_reservations ir

       JOIN public.orders o
         ON o.id = ir.order_id

       JOIN public.inventory_cleanup_settings s
         ON s.id = 1

       WHERE ir.status = 'ACTIVE'

         AND ir.expires_at <= NOW()

         AND o.status = 'PENDING'

         AND o.created_at >= s.safe_from

         AND NOT EXISTS (
           SELECT 1
           FROM public.payments p
           WHERE p.order_id = o.id
         )

         AND NOT EXISTS (
           SELECT 1
           FROM public.maya_payment_attempts a
           WHERE a.order_id = o.id
         )

       ORDER BY ir.order_id

       LIMIT $1`,

      [safeLimit]
    );

  const results = [];

  for (const row of candidates.rows) {
    try {
      const result =
        await expireOneOrder(
          row.order_id
        );

      results.push(result);

    } catch (error) {
      console.error(
        "Inventory cleanup failed:",

        {
          orderId: row.order_id,

          message: error.message
        }
      );
    }
  }

  return {
    checked:
      candidates.rowCount,

    restored:
      results.filter(
        result =>
          result.result === "EXPIRED"
      ).length,

    results
  };
}

module.exports = {
  expireOneOrder,

  cleanupExpiredReservations
};
