
const { GoogleGenAI } = require("@google/genai");

const env = require("../config/environment");
const ApiError = require("../utils/ApiError");

const quota = require("./aiQuotaService");

let client = null;

function getClient() {
  if (!env.GEMINI_API_KEY) {
    throw new ApiError(
      503,
      "AI_NOT_CONFIGURED",
      "The AI assistant is currently unavailable."
    );
  }

  if (!client) {
    client = new GoogleGenAI({
      apiKey: env.GEMINI_API_KEY,

      httpOptions: {
        timeout: 15000,

        retryOptions: {
          attempts: 1
        }
      }
    });
  }

  return client;
}

function getErrorStatus(error) {
  return Number(
    error.status ||
    error.statusCode ||
    error.response?.status ||
    0
  );
}

function normalizeError(error) {
  if (error instanceof ApiError) {
    return error;
  }

  const status = getErrorStatus(error);

  if (status === 429) {
    return new ApiError(
      429,
      "AI_RATE_LIMIT",
      "Gemini's temporary usage limit has been reached. Product browsing remains available."
    );
  }

  return new ApiError(
    503,
    "AI_UNAVAILABLE",
    "AI generation is temporarily unavailable. You can still browse products and manage your orders."
  );
}

async function generateAI(
  systemInstruction,
  contents,
  userId
) {
  const ai = getClient();

  const estimatedTokens =
    quota.estimateInputTokens(
      systemInstruction,
      contents
    );

  // Reserve quota BEFORE contacting Gemini.
  const requestId = await quota.reserveRequest(
    userId,
    env.GEMINI_MODEL,
    estimatedTokens
  );

  let response;
  let usage;

  try {
    console.log(
      "Farm2Fork: Gemini quota reserved.",
      requestId
    );

    response = await ai.models.generateContent({
      model: env.GEMINI_MODEL,

      contents,

      config: {
        systemInstruction,
        temperature: 0.3,
        maxOutputTokens: 2048,
        responseMimeType: "application/json"
      }
    });

    usage = {
      inputTokens:
        response.usageMetadata
          ?.promptTokenCount || 0,

      outputTokens:
        response.usageMetadata
          ?.candidatesTokenCount || 0,

      totalTokens:
        response.usageMetadata
          ?.totalTokenCount || 0
    };

  } catch (error) {
    const normalized = normalizeError(error);

    try {
      await quota.failRequest(
        requestId,
        normalized.code || "AI_REQUEST_FAILED"
      );
    } catch (loggingError) {
      console.error(
        "Gemini failure logging error:",
        loggingError.message
      );
    }

    throw normalized;
  }

  // Record provider consumption even if
  // the generated response cannot be parsed.
  try {
    await quota.completeRequest(
      requestId,
      usage
    );
  } catch (loggingError) {
    console.error(
      "Gemini usage logging error:",
      loggingError.message
    );

    // The RESERVED record remains counted.
    // Never retry the Gemini call here.
  }

  if (!response.text) {
    throw new ApiError(
      502,
      "EMPTY_AI_RESPONSE",
      "The AI assistant returned an empty response."
    );
  }

  let data;

  try {
    data = JSON.parse(response.text);
  } catch {
    throw new ApiError(
      502,
      "INVALID_AI_RESPONSE",
      "The AI assistant returned an incomplete response. Please simplify your request."
    );
  }

  console.log(
    "Farm2Fork: Gemini request completed.",
    usage
  );

  return {
    data,
    usage
  };
}

module.exports = {
  generateAI
};
