
const { z } = require("zod");

const ApiError = require("../utils/ApiError");

const MAX_INTEGER = 2147483647;

const uuidSchema = z.string().uuid();

// Validate adjustments before opening a transaction.
function validateAdjustment(productId, user, data) {
  if (
    !user ||
    !["SELLER", "ADMIN"].includes(user.role) ||
    !uuidSchema.safeParse(user.id).success
  ) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "You cannot adjust product inventory."
    );
  }

  if (!uuidSchema.safeParse(productId).success) {
    throw new ApiError(
      400,
      "INVALID_PRODUCT_ID",
      "A valid product ID is required."
    );
  }

  if (
    !data ||
    !Number.isSafeInteger(data.change) ||
    data.change === 0 ||
    Math.abs(data.change) > MAX_INTEGER
  ) {
    throw new ApiError(
      422,
      "INVALID_STOCK_CHANGE",
      "Stock change must be a nonzero integer."
    );
  }

  const reason = String(
    data.reason || ""
  ).trim();

  if (reason.length > 1000) {
    throw new ApiError(
      422,
      "INVALID_STOCK_REASON",
      "Stock adjustment reason is too long."
    );
  }

  let idempotencyKey = null;

  if (data.idempotency_key != null) {
    const parsed = uuidSchema.safeParse(
      data.idempotency_key
    );

    if (!parsed.success) {
      throw new ApiError(
        422,
        "INVALID_IDEMPOTENCY_KEY",
        "A valid UUID idempotency key is required."
      );
    }

    idempotencyKey = parsed.data.toLowerCase();
  }

  return {
    change: data.change,
    reason,
    idempotencyKey
  };
}

// Select a compatible transaction enum without
// changing the existing Supabase enum.
async function resolveTransactionType(
  client,
  change
) {
  const result = await client.query(`
    SELECT e.enumlabel
    FROM pg_enum e
    JOIN pg_type t
      ON t.oid = e.enumtypid
    JOIN pg_attribute a
      ON a.atttypid = t.oid
    JOIN pg_class c
      ON c.oid = a.attrelid
    JOIN pg_namespace n
      ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'inventory_transactions'
      AND a.attname = 'transaction_type'
    ORDER BY e.enumsortorder
  `);

  const labels = result.rows.map(
    row => row.enumlabel
  );

  const candidates = change > 0
    ? ["RESTOCK", "STOCK_IN", "IN", "ADJUSTMENT"]
    : ["STOCK_OUT", "OUT", "ADJUSTMENT"];

  const type = candidates.find(
    candidate => labels.includes(candidate)
  );

  if (!type) {
    throw new ApiError(
      409,
      "INVENTORY_ENUM_CONFIGURATION",
      "Inventory enum needs a compatible adjustment type.",
      { allowedTypes: labels }
    );
  }

  return type;
}

// Convert an existing transaction into a response.
function formatTransaction(row, replayed) {
  const previous = Number(row.previous_quantity);
  const next = Number(row.new_quantity);

  return {
    transaction_id: row.id,

    product_id: row.product_id,

    previous_quantity: previous,

    new_quantity: next,

    change: next - previous,

    reason: row.notes,

    idempotency_key: row.idempotency_key,

    replayed,

    created_at: row.created_at
  };
}

// Prevent reuse of the same request key for
// a different product, quantity or reason.
function assertSameRequest(
  transaction,
  productId,
  adjustment
) {
  const originalChange =
    Number(transaction.new_quantity) -
    Number(transaction.previous_quantity);

  if (
    String(transaction.product_id).toLowerCase() !==
      String(productId).toLowerCase() ||

    originalChange !== adjustment.change ||

    String(transaction.notes || "") !==
      adjustment.reason
  ) {
    throw new ApiError(
      409,
      "IDEMPOTENCY_KEY_CONFLICT",
      "This request key was already used for a different inventory adjustment."
    );
  }
}

// Factory permits automated testing without
// connecting to the actual Supabase database.
function createInventoryService({
  db,
  catalog
}) {
  async function adjustStock(
    productId,
    user,
    data
  ) {
    const adjustment = validateAdjustment(
      productId,
      user,
      data
    );

    // Preserve the existing authorization check.
    await catalog.getAuthorizedProduct(
      productId,
      user
    );

    return db.withTransaction(async client => {
      const key = adjustment.idempotencyKey;

      if (key) {
        // Serialize requests for the same user/key,
        // even if they target different products.
        //
        // The lock automatically releases when
        // this database transaction ends.
        await client.query(
          `
            SELECT pg_advisory_xact_lock(
              hashtextextended(
                $1::text,
                0::bigint
              )
            )
          `,
          [
            `inventory:${user.id.toLowerCase()}:${key}`
          ]
        );
      }

      // Lock the product and verify ownership
      // again inside the actual transaction.
      const productResult = await client.query(
        `
          SELECT
            p.id,
            p.stock_quantity
          FROM public.products p
          WHERE p.id = $1::uuid
            AND (
              $2::boolean
              OR EXISTS (
                SELECT 1
                FROM public.seller_profiles s
                WHERE s.id = p.seller_id
                  AND s.user_id = $3::uuid
              )
            )
          FOR UPDATE OF p
        `,
        [
          productId,
          user.role === "ADMIN",
          user.id
        ]
      );

      if (!productResult.rowCount) {
        throw new ApiError(
          404,
          "PRODUCT_NOT_FOUND",
          "Product not found or not accessible."
        );
      }

      // Check for an already committed request.
      if (key) {
        const existing = await client.query(
          `
            SELECT
              id,
              product_id,
              previous_quantity,
              new_quantity,
              notes,
              idempotency_key,
              created_at
            FROM public.inventory_transactions
            WHERE user_id = $1::uuid
              AND idempotency_key = $2::uuid
            LIMIT 1
          `,
          [user.id, key]
        );

        if (existing.rowCount > 0) {
          const transaction = existing.rows[0];

          assertSameRequest(
            transaction,
            productId,
            adjustment
          );

          // Return the original transaction.
          // Do not modify product stock again.
          return formatTransaction(
            transaction,
            true
          );
        }
      }

      const previous = Number(
        productResult.rows[0].stock_quantity
      );

      if (
        !Number.isSafeInteger(previous) ||
        previous < 0
      ) {
        throw new ApiError(
          409,
          "INVALID_CURRENT_STOCK",
          "The current stock quantity is invalid."
        );
      }

      const next =
        previous + adjustment.change;

      if (next < 0) {
        throw new ApiError(
          409,
          "INSUFFICIENT_STOCK",
          "Stock cannot become negative."
        );
      }

      if (
        !Number.isSafeInteger(next) ||
        next > MAX_INTEGER
      ) {
        throw new ApiError(
          422,
          "STOCK_LIMIT_EXCEEDED",
          "The resulting stock quantity is too large."
        );
      }

      const transactionType =
        await resolveTransactionType(
          client,
          adjustment.change
        );

      await client.query(
        `
          UPDATE public.products
          SET stock_quantity = $1::integer,
              updated_at = NOW()
          WHERE id = $2::uuid
        `,
        [next, productId]
      );

      // The stock update and audit insertion
      // are committed together or rolled back
      // together if any operation fails.
      const inserted = await client.query(
        `
          INSERT INTO public.inventory_transactions (
            product_id,
            user_id,
            transaction_type,
            quantity,
            previous_quantity,
            new_quantity,
            notes,
            idempotency_key
          )
          VALUES (
            $1::uuid,
            $2::uuid,
            $3,
            $4::integer,
            $5::integer,
            $6::integer,
            $7::text,
            $8::uuid
          )
          RETURNING
            id,
            product_id,
            previous_quantity,
            new_quantity,
            notes,
            idempotency_key,
            created_at
        `,
        [
          productId,
          user.id,
          transactionType,
          Math.abs(adjustment.change),
          previous,
          next,
          adjustment.reason,
          key
        ]
      );

      return formatTransaction(
        inserted.rows[0],
        false
      );
    });
  }

  return {
    adjustStock
  };
}

// Load actual database dependencies only when
// a real inventory request is executed.
async function adjustStock(
  productId,
  user,
  data
) {
  const db = require("../config/database");

  const catalog = require("./catalogService");

  const service = createInventoryService({
    db,
    catalog
  });

  return service.adjustStock(
    productId,
    user,
    data
  );
}

module.exports = {
  adjustStock,
  createInventoryService,
  validateAdjustment,
  assertSameRequest,
  formatTransaction
};
