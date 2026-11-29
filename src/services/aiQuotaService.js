
const db = require("../config/database");
const ApiError = require("../utils/ApiError");

const LIMITS = Object.freeze({
  GLOBAL_RPM: 12,
  GLOBAL_RPD: 400,
  GLOBAL_TPM: 200000,

  USER_RPM: 3,
  USER_RPD: 20,

  MAX_INPUT_ESTIMATE: 16000
});

/**
 * Estimate the size of a text-only Gemini request.
 * This is a conservative estimate, not an exact
 * Gemini tokenizer calculation.
 */
function estimateInputTokens(
  systemInstruction,
  contents
) {
  const text = [
    JSON.stringify(systemInstruction || ""),
    JSON.stringify(contents || "")
  ].join("\n");

  return Buffer.byteLength(text, "utf8") + 256;
}

/**
 * Reserve quota before contacting Gemini.
 */
async function reserveRequest(
  userId,
  modelName,
  estimatedInputTokens
) {
  if (!userId || !modelName) {
    throw new ApiError(
      500,
      "AI_QUOTA_CONFIGURATION",
      "AI quota configuration is incomplete."
    );
  }

  if (
    !Number.isSafeInteger(estimatedInputTokens) ||
    estimatedInputTokens < 0 ||
    estimatedInputTokens > LIMITS.MAX_INPUT_ESTIMATE
  ) {
    throw new ApiError(
      422,
      "AI_PROMPT_TOO_LARGE",
      "Your AI request is too large. Please shorten your message."
    );
  }

  return db.withTransaction(async (client) => {

    // Serialize quota reservations across
    // all backend instances.
    await client.query(
      "SELECT pg_advisory_xact_lock($1::bigint)",
      [48291031]
    );

    const result = await client.query(`
      WITH quota_clock AS (
        SELECT clock_timestamp() AS request_time
      ),

      boundaries AS (
        SELECT
          qc.request_time,

          qc.request_time - INTERVAL '60 seconds'
            AS minute_start,

          (
            date_trunc(
              'day',
              qc.request_time AT TIME ZONE
                'America/Los_Angeles'
            ) AT TIME ZONE
                'America/Los_Angeles'
          ) AS day_start

        FROM quota_clock qc
      )

      SELECT

        COUNT(*) FILTER (
          WHERE q.created_at >= b.minute_start
        )::integer AS global_rpm,

        COUNT(*) FILTER (
          WHERE q.created_at >= b.day_start
        )::integer AS global_rpd,

        COUNT(*) FILTER (
          WHERE q.user_id = $1::uuid
            AND q.created_at >= b.minute_start
        )::integer AS user_rpm,

        COUNT(*) FILTER (
          WHERE q.user_id = $1::uuid
            AND q.created_at >= b.day_start
        )::integer AS user_rpd,

        COALESCE(
          SUM(
            GREATEST(
              q.estimated_input_tokens,
              q.input_tokens
            )
          ) FILTER (
            WHERE q.created_at >= b.minute_start
          ),
          0
        ) AS global_tpm

      FROM public.ai_quota_requests q

      CROSS JOIN boundaries b

      WHERE q.created_at >= LEAST(
        b.minute_start,
        b.day_start
      )
    `, [userId]);

    const usage = result.rows[0];

    // Global daily protection.
    if (
      Number(usage.global_rpd) >=
      LIMITS.GLOBAL_RPD
    ) {
      throw new ApiError(
        429,
        "AI_DAILY_LIMIT",
        "The Farm2Fork daily AI allowance has been reached. You can still browse products and manage orders."
      );
    }

    // Individual daily protection.
    if (
      Number(usage.user_rpd) >=
      LIMITS.USER_RPD
    ) {
      throw new ApiError(
        429,
        "AI_USER_DAILY_LIMIT",
        "You have reached your daily AI allowance."
      );
    }

    // Global requests per minute.
    if (
      Number(usage.global_rpm) >=
      LIMITS.GLOBAL_RPM
    ) {
      throw new ApiError(
        429,
        "AI_MINUTE_LIMIT",
        "The AI assistant is busy. Please try again shortly."
      );
    }

    // Individual requests per minute.
    if (
      Number(usage.user_rpm) >=
      LIMITS.USER_RPM
    ) {
      throw new ApiError(
        429,
        "AI_USER_MINUTE_LIMIT",
        "Please wait before sending another AI request."
      );
    }

    // Global input-token protection.
    if (
      Number(usage.global_tpm) +
        estimatedInputTokens >
      LIMITS.GLOBAL_TPM
    ) {
      throw new ApiError(
        429,
        "AI_TOKEN_LIMIT",
        "The temporary AI token allowance has been reached. Please try again shortly."
      );
    }

    // Reserve the request atomically.
    const reservation = await client.query(`
      INSERT INTO public.ai_quota_requests (
        user_id,
        model_name,
        estimated_input_tokens,
        status,
        created_at
      )
      VALUES (
        $1::uuid,
        $2::text,
        $3::integer,
        'RESERVED',
        clock_timestamp()
      )
      RETURNING id
    `, [
      userId,
      modelName,
      estimatedInputTokens
    ]);

    return reservation.rows[0].id;
  });
}

/**
 * Record successful provider consumption.
 */
async function completeRequest(
  requestId,
  usage = {}
) {
  await db.query(`
    UPDATE public.ai_quota_requests

    SET
      status = 'SUCCESS',
      input_tokens = $2::integer,
      output_tokens = $3::integer,
      total_tokens = $4::integer,
      completed_at = NOW()

    WHERE id = $1::uuid
      AND status = 'RESERVED'
  `, [
    requestId,
    Number(usage.inputTokens || 0),
    Number(usage.outputTokens || 0),
    Number(usage.totalTokens || 0)
  ]);
}

/**
 * Record failed provider attempts.
 *
 * Failed requests remain counted because
 * the provider may have processed them.
 */
async function failRequest(
  requestId,
  errorCode
) {
  await db.query(`
    UPDATE public.ai_quota_requests

    SET
      status = 'FAILED',
      error_code = $2::text,
      completed_at = NOW()

    WHERE id = $1::uuid
      AND status = 'RESERVED'
  `, [
    requestId,
    String(errorCode || "AI_REQUEST_FAILED")
      .slice(0, 120)
  ]);
}

module.exports = {
  LIMITS,
  estimateInputTokens,
  reserveRequest,
  completeRequest,
  failRequest
};
