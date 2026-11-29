
const db = require("../config/database");

// Save a generated meal plan.
async function createMealPlan(userId, data) {
  const result = await db.query(
    `
      INSERT INTO public.meal_plans (
        user_id,
        title,
        budget,
        plan
      )
      VALUES (
        $1::uuid,
        $2::text,
        $3::numeric,
        $4::jsonb
      )
      RETURNING *
    `,
    [
      userId,
      data.title,
      data.budget,
      JSON.stringify(data.plan)
    ]
  );

  return result.rows[0];
}

// List meal plans belonging to the current user.
async function getMealPlans(
  userId,
  limit = 20,
  offset = 0
) {
  const result = await db.query(
    `
      SELECT
        id,
        title,
        budget,
        plan,
        created_at
      FROM public.meal_plans
      WHERE user_id = $1::uuid
      ORDER BY created_at DESC, id DESC
      LIMIT $2::integer
      OFFSET $3::integer
    `,
    [userId, limit, offset]
  );

  return result.rows;
}

// Retrieve a single owned meal plan.
async function getMealPlan(id, userId) {
  const result = await db.query(
    `
      SELECT
        id,
        title,
        budget,
        plan,
        created_at
      FROM public.meal_plans
      WHERE id = $1::uuid
        AND user_id = $2::uuid
      LIMIT 1
    `,
    [id, userId]
  );

  return result.rows[0] || null;
}

// Delete only an owned meal plan.
async function deleteMealPlan(id, userId) {
  const result = await db.query(
    `
      DELETE FROM public.meal_plans
      WHERE id = $1::uuid
        AND user_id = $2::uuid
      RETURNING id
    `,
    [id, userId]
  );

  return result.rowCount > 0;
}

module.exports = {
  createMealPlan,
  getMealPlans,
  getMealPlan,
  deleteMealPlan
};
