
const test = require("node:test");

const assert = require(
  "node:assert/strict"
);

const {
  validateRequest,
  validateGeneratedPlan,
  generateMealPlan
} = require(
  "../src/services/mealPlanService"
);

// ============================================
// MOCK MARKETPLACE DATA
// ============================================

const products = [
  {
    id: "00000000-0000-4000-8000-000000000001",

    name: "Fresh Eggplant",

    price: 70,

    unit: "kg",

    stock_quantity: 20,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  },

  {
    id: "00000000-0000-4000-8000-000000000002",

    name: "Fresh Red Tomatoes",

    price: 79.98,

    unit: "kg",

    stock_quantity: 100,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  }
];

function makeRequest(overrides = {}) {
  return validateRequest({
    days: 1,

    servings: 4,

    budget: 300,

    meals: ["LUNCH"],

    preferences: "Filipino vegetable meals",

    allergies: [],

    ...overrides
  });
}

function makePlan() {
  return {
    title: "Filipino Vegetable Meal Plan",

    days: [
      {
        day: 1,

        meals: [
          {
            type: "LUNCH",

            name: "Ensaladang Talong",

            ingredients: [
              "Eggplant",
              "Tomatoes"
            ],

            preparation:
              "Grill the eggplant until tender and combine with washed chopped tomatoes.",

            cooking_minutes: 20
          }
        ]
      }
    ],

    shopping_list: [
      {
        product_id: products[0].id,

        quantity: 1
      },

      {
        product_id: products[1].id,

        quantity: 1
      }
    ],

    missing_ingredients: [
      "Salt",
      "Vinegar"
    ],

    notes: [
      "Delivery fees are excluded."
    ]
  };
}

function hasCode(code) {
  return error =>
    error.code === code;
}

// ============================================
// REQUEST VALIDATION TESTS
// ============================================

test(
  "Accepts valid meal planning request",
  () => {
    const request = makeRequest();

    assert.equal(request.days, 1);

    assert.equal(request.servings, 4);

    assert.equal(request.budget, 300);
  }
);

test(
  "Accepts seven-day meal planning request",
  () => {
    const request = makeRequest({
      days: 7
    });

    assert.equal(request.days, 7);
  }
);

test(
  "Rejects more than seven days",
  () => {
    assert.throws(
      () => makeRequest({
        days: 8
      }),

      hasCode(
        "INVALID_MEAL_PLAN_REQUEST"
      )
    );
  }
);

test(
  "Rejects zero servings",
  () => {
    assert.throws(
      () => makeRequest({
        servings: 0
      }),

      hasCode(
        "INVALID_MEAL_PLAN_REQUEST"
      )
    );
  }
);

test(
  "Rejects negative budget",
  () => {
    assert.throws(
      () => makeRequest({
        budget: -100
      }),

      hasCode(
        "INVALID_MEAL_PLAN_REQUEST"
      )
    );
  }
);

test(
  "Rejects budget with excessive decimal places",
  () => {
    assert.throws(
      () => makeRequest({
        budget: 100.123
      }),

      hasCode(
        "INVALID_MEAL_PLAN_REQUEST"
      )
    );
  }
);

test(
  "Rejects duplicate requested meal types",
  () => {
    assert.throws(
      () => makeRequest({
        meals: [
          "LUNCH",
          "LUNCH"
        ]
      }),

      hasCode(
        "INVALID_MEAL_PLAN_REQUEST"
      )
    );
  }
);

// ============================================
// GENERATED PLAN VALIDATION TESTS
// ============================================

test(
  "Valid meal plan uses actual database prices",
  () => {
    const result =
      validateGeneratedPlan(
        makePlan(),
        makeRequest(),
        products
      );

    assert.equal(
      result.estimated_total,
      149.98
    );

    assert.equal(
      result.budget.remaining,
      150.02
    );

    assert.equal(
      result.budget.within_budget,
      true
    );

    assert.equal(
      result.shopping_list.length,
      2
    );
  }
);

test(
  "Rejects an over-budget meal plan",
  () => {
    assert.throws(
      () => validateGeneratedPlan(
        makePlan(),

        makeRequest({
          budget: 100
        }),

        products
      ),

      hasCode(
        "MEAL_PLAN_OVER_BUDGET"
      )
    );
  }
);

test(
  "Rejects a generated plan with missing days",
  () => {
    assert.throws(
      () => validateGeneratedPlan(
        makePlan(),

        makeRequest({
          days: 2
        }),

        products
      ),

      hasCode(
        "INCOMPLETE_MEAL_PLAN"
      )
    );
  }
);

test(
  "Rejects duplicate day numbers",
  () => {
    const plan = makePlan();

    plan.days.push(
      structuredClone(plan.days[0])
    );

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest({
          days: 2
        }),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN"
      )
    );
  }
);

test(
  "Rejects a plan with missing requested meals",
  () => {
    assert.throws(
      () => validateGeneratedPlan(
        makePlan(),

        makeRequest({
          meals: [
            "LUNCH",
            "DINNER"
          ]
        }),

        products
      ),

      hasCode(
        "INCOMPLETE_MEAL_PLAN"
      )
    );
  }
);

test(
  "Rejects unavailable marketplace product IDs",
  () => {
    const plan = makePlan();

    plan.shopping_list[0].product_id =
      "00000000-0000-4000-8000-000000000099";

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN_PRODUCTS"
      )
    );
  }
);

test(
  "Rejects insufficient product stock",
  () => {
    const plan = makePlan();

    plan.shopping_list[0].quantity = 100;

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest({
          budget: 10000
        }),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN_PRODUCTS"
      )
    );
  }
);

test(
  "Rejects duplicate shopping-list products",
  () => {
    const plan = makePlan();

    plan.shopping_list.push({
      ...plan.shopping_list[0]
    });

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN_PRODUCTS"
      )
    );
  }
);

test(
  "Rejects an empty marketplace shopping list",
  () => {
    const plan = makePlan();

    plan.shopping_list = [];

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "NO_AFFORDABLE_PRODUCTS"
      )
    );
  }
);

test(
  "Preserves missing ingredient information",
  () => {
    const result =
      validateGeneratedPlan(
        makePlan(),
        makeRequest(),
        products
      );

    assert.deepEqual(
      result.missing_ingredients,
      [
        "Salt",
        "Vinegar"
      ]
    );

    assert.equal(
      result.includes_delivery,
      false
    );
  }
);

test(
  "Seller cannot generate customer meal plans",
  async () => {
    await assert.rejects(
      generateMealPlan(
        {
          id: "test-seller",

          role: "SELLER"
        },

        {
          days: 1,

          servings: 4,

          budget: 300
        }
      ),

      hasCode("FORBIDDEN")
    );
  }
);
