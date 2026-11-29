
const { z } = require("zod");

const aiService = require("../services/aiService");

const repository = require(
  "../repositories/aiRepository"
);

const inventory = require(
  "../services/inventoryService"
);

const ApiError = require("../utils/ApiError");

// ============================================
// VALIDATION SCHEMAS
// ============================================

const uuidSchema = z.string().uuid();

const chatSchema = z.object({
  message: z.string()
    .trim()
    .min(1)
    .max(2000),

  conversation_id: z.string()
    .uuid()
    .optional(),

  budget: z.number()
    .finite()
    .min(0.01)
    .max(1000000)
    .refine(
      value =>
        Math.abs(
          value * 100 -
          Math.round(value * 100)
        ) < 0.000001,
      {
        message:
          "Budget must have at most two decimal places."
      }
    )
    .optional()
});

const restockSchema = z.object({
  product_id: z.string().uuid(),

  quantity: z.number()
    .int()
    .positive()
    .max(10000),

  confirmed: z.literal(true),

  idempotency_key: z.string()
    .uuid()

}).strict();

// ============================================
// ID VALIDATION
// ============================================

function validateId(id) {
  if (!uuidSchema.safeParse(id).success) {
    throw new ApiError(
      400,
      "INVALID_ID",
      "A valid ID is required."
    );
  }

  return id;
}

// ============================================
// SEND AI CHAT MESSAGE
// ============================================

async function chat(req, res, next) {
  try {
    const result = chatSchema.safeParse(
      req.body
    );

    if (!result.success) {
      throw new ApiError(
        422,
        "VALIDATION_ERROR",
        "Please provide a valid message and budget.",
        result.error.flatten()
      );
    }

    if (
      result.data.budget !== undefined &&
      req.user.role !== "CUSTOMER"
    ) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Shopping budgets are available to customers only."
      );
    }

    const data = await aiService.chat(
      req.user,
      result.data.message,
      result.data.conversation_id,
      result.data.budget
    );

    return res.json({
      success: true,
      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// GET CONVERSATIONS
// ============================================

async function conversations(req, res, next) {
  try {
    const data =
      await repository.getConversations(
        req.user.id
      );

    return res.json({
      success: true,
      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// GET CONVERSATION MESSAGES
// ============================================

async function messages(req, res, next) {
  try {
    const id = validateId(
      req.params.id
    );

    const conversation =
      await repository.getConversation(
        id,
        req.user.id
      );

    if (!conversation) {
      throw new ApiError(
        404,
        "CHAT_NOT_FOUND",
        "Conversation not found."
      );
    }

    const data =
      await repository.getMessages(
        id,
        req.user.id
      );

    return res.json({
      success: true,
      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// DELETE CONVERSATION
// ============================================

async function removeConversation(
  req,
  res,
  next
) {
  try {
    const deleted =
      await repository.deleteConversation(
        validateId(req.params.id),
        req.user.id
      );

    if (!deleted) {
      throw new ApiError(
        404,
        "CHAT_NOT_FOUND",
        "Conversation not found."
      );
    }

    return res.json({
      success: true,

      message: "Conversation deleted."
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// SAVE RECIPE
// ============================================

async function saveRecipe(req, res, next) {
  try {
    if (req.user.role !== "CUSTOMER") {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Recipe saving is available to customers only."
      );
    }

    const result =
      aiService.recipeSchema.safeParse(
        req.body
      );

    if (!result.success) {
      throw new ApiError(
        422,
        "INVALID_RECIPE",
        "Recipe information is incomplete.",
        result.error.flatten()
      );
    }

    const data =
      await repository.saveRecipe(
        req.user.id,
        result.data
      );

    return res.status(201).json({
      success: true,
      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// GET SAVED RECIPES
// ============================================

async function recipes(req, res, next) {
  try {
    if (req.user.role !== "CUSTOMER") {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "The recipe book is available to customers only."
      );
    }

    const data =
      await repository.getRecipes(
        req.user.id
      );

    return res.json({
      success: true,
      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// DELETE SAVED RECIPE
// ============================================

async function removeRecipe(req, res, next) {
  try {
    if (req.user.role !== "CUSTOMER") {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Recipe management is available to customers only."
      );
    }

    const deleted =
      await repository.deleteRecipe(
        validateId(req.params.id),
        req.user.id
      );

    if (!deleted) {
      throw new ApiError(
        404,
        "RECIPE_NOT_FOUND",
        "Recipe not found."
      );
    }

    return res.json({
      success: true,

      message: "Recipe deleted."
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// FARMER-CONFIRMED RESTOCK
// ============================================

async function restock(req, res, next) {
  try {
    if (req.user.role !== "SELLER") {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "Only sellers can confirm restocking."
      );
    }

    const result = restockSchema.safeParse(
      req.body
    );

    if (!result.success) {
      throw new ApiError(
        422,
        "INVALID_RESTOCK_REQUEST",
        "Provide a valid product, positive quantity, confirmation and a unique request key.",
        result.error.flatten()
      );
    }

    const data = await inventory.adjustStock(
      result.data.product_id,

      req.user,

      {
        change: result.data.quantity,

        reason:
          "Farmer-confirmed AI-assisted restock",

        idempotency_key:
          result.data.idempotency_key
      }
    );

    return res.status(
      data.replayed ? 200 : 201
    ).json({
      success: true,

      message: data.replayed
        ? "This stock receipt was already processed. Inventory was not changed again."
        : "Stock received and inventory updated successfully.",

      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// CONTROLLER EXPORTS
// ============================================

module.exports = {
  chat,
  conversations,
  messages,
  removeConversation,
  saveRecipe,
  recipes,
  removeRecipe,
  restock
};
