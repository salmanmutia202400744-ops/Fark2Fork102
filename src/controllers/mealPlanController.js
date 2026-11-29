
const { z } = require("zod");

const mealPlanService = require(
  "../services/mealPlanService"
);

const ApiError = require(
  "../utils/ApiError"
);

// ============================================
// VALIDATION
// ============================================

const uuidSchema = z.string().uuid();

const paginationSchema = z.object({
  page: z.coerce.number()
    .int()
    .min(1)
    .max(10000)
    .default(1),

  limit: z.coerce.number()
    .int()
    .min(1)
    .max(50)
    .default(20)
});

function validateId(id) {
  if (
    !uuidSchema.safeParse(id).success
  ) {
    throw new ApiError(
      400,
      "INVALID_ID",
      "A valid meal plan ID is required."
    );
  }

  return id;
}

// ============================================
// GENERATE AND SAVE MEAL PLAN
// ============================================

async function generate(
  req,
  res,
  next
) {
  try {
    const data =
      await mealPlanService.generateMealPlan(
        req.user,
        req.body
      );

    return res.status(201).json({
      success: true,

      message:
        "Meal plan generated and saved successfully.",

      data
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// LIST SAVED MEAL PLANS
// ============================================

async function list(
  req,
  res,
  next
) {
  try {
    const parsed =
      paginationSchema.safeParse(
        req.query
      );

    if (!parsed.success) {
      throw new ApiError(
        422,
        "INVALID_PAGINATION",
        "Please provide valid pagination values.",
        parsed.error.flatten()
      );
    }

    const {
      page,
      limit
    } = parsed.data;

    const data =
      await mealPlanService.listMealPlans(
        req.user,
        page,
        limit
      );

    return res.json({
      success: true,
      data,

      meta: {
        page,
        limit,
        count: data.length
      }
    });

  } catch (error) {
    next(error);
  }
}

// ============================================
// GET SPECIFIC MEAL PLAN
// ============================================

async function get(
  req,
  res,
  next
) {
  try {
    const id = validateId(
      req.params.id
    );

    const data =
      await mealPlanService.getMealPlan(
        req.user,
        id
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
// VALIDATE CURRENT SHOPPING LIST
// ============================================

async function shoppingList(
  req,
  res,
  next
) {
  try {
    const id = validateId(
      req.params.id
    );

    const data =
      await mealPlanService.checkShoppingList(
        req.user,
        id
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
// DELETE MEAL PLAN
// ============================================

async function remove(
  req,
  res,
  next
) {
  try {
    const id = validateId(
      req.params.id
    );

    await mealPlanService.deleteMealPlan(
      req.user,
      id
    );

    return res.json({
      success: true,

      message:
        "Meal plan deleted successfully."
    });

  } catch (error) {
    next(error);
  }
}

module.exports = {
  generate,
  list,
  get,
  shoppingList,
  remove
};
