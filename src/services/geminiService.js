
const { GoogleGenAI } = require("@google/genai");
const env = require("../config/environment");
const ApiError = require("../utils/ApiError");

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
        timeout: 15000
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

async function generateAI(systemInstruction, contents) {
  const ai = getClient();

  try {
    console.log("Farm2Fork: Sending Gemini request.");

    const response = await ai.models.generateContent({
      model: env.GEMINI_MODEL,

      contents,

      config: {
        systemInstruction,
        temperature: 0.3,
        maxOutputTokens: 2048,
        responseMimeType: "application/json"
      }
    });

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
        "The AI assistant returned an incomplete or invalid response."
      );
    }

    const usage = {
      inputTokens:
        response.usageMetadata?.promptTokenCount || 0,

      outputTokens:
        response.usageMetadata?.candidatesTokenCount || 0,

      totalTokens:
        response.usageMetadata?.totalTokenCount || 0
    };

    console.log("Gemini request successful:", usage);

    return {
      data,
      usage
    };

  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    const status = getErrorStatus(error);

    console.error("Gemini request failed:", {
      status,
      name: error.name
    });

    if (status === 429) {
      throw new ApiError(
        429,
        "AI_RATE_LIMIT",
        "The AI usage limit has been reached. You can still browse products and check inventory."
      );
    }

    throw new ApiError(
      503,
      "AI_UNAVAILABLE",
      "The AI assistant is temporarily unavailable. Product browsing and inventory services remain available."
    );
  }
}

module.exports = {
  generateAI
};
