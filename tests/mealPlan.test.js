
const test = require("node:test");

const assert = require(
  "node:assert/strict"
);

const {
  validateRequest,

  validateGeneratedPlan,

  deriveShoppingList,

  generateMealPlan

} = require(
  "../src/services/mealPlanService"
);

// ============================================
// TEST PRODUCTS
// ============================================

const products = [
  {
    id:
      "00000000-0000-4000-8000-000000000001",

    name:
      "Fresh Eggplant (Talong)",

    price: 70,

    unit: "kg",

    stock_quantity: 20,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  },

  {
    id:
      "00000000-0000-4000-8000-000000000002",

    name:
      "Fresh Red Tomatoes",

    price: 79.98,

    unit: "kg",

    stock_quantity: 100,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  },

  {
    id:
      "00000000-0000-4000-8000-000000000003",

    name:
      "Fresh Ampalaya",

    price: 90,

    unit: "kg",

    stock_quantity: 20,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  },

  {
    id:
      "00000000-0000-4000-8000-000000000004",

    name:
      "Fresh Pechay",

    price: 45,

    unit: "Bundle",

    stock_quantity: 14,

    minimum_order_quantity: 1,

    status: "ACTIVE"
  }
];

// ============================================
// TEST HELPERS
// ============================================

function makeRequest(
  overrides = {}
) {
  return validateRequest({
    days: 1,

    servings: 4,

    budget: 300,

    meals: ["LUNCH"],

    preferences:
      "Affordable Filipino vegetables",

    allergies: [],

    ...overrides
  });
}

function ingredient(
  product,
  quantity
) {
  return {
    source: "MARKETPLACE",

    product_id:
      product.id,

    quantity,

    unit:
      product.unit
  };
}

function makeMeal(
  type = "LUNCH",
  ingredients = [
    ingredient(
      products[0],
      1
    ),

    ingredient(
      products[1],
      0.5
    )
  ]
) {
  return {
    type,

    name:
      "Filipino Vegetable Meal",

    ingredients: [
      ...ingredients,

      {
        source: "EXTERNAL",

        name: "Garlic",

        amount: "2 cloves"
      }
    ],

    preparation:
      "Wash the vegetables and cook until tender with garlic.",

    cooking_minutes: 20
  };
}

function makePlan() {
  return {
    title:
      "Affordable Filipino Meal Plan",

    days: [
      {
        day: 1,

        meals: [
          makeMeal()
        ]
      }
    ]
  };
}

function hasCode(code) {
  return error =>
    error.code === code;
}

// ============================================
// REQUEST VALIDATION
// ============================================

test(
  "Accepts valid meal planning request",
  () => {
    const result =
      makeRequest();

    assert.equal(
      result.days,
      1
    );

    assert.equal(
      result.budget,
      300
    );
  }
);

test(
  "Accepts a seven-day request",
  () => {
    const result =
      makeRequest({
        days: 7
      });

    assert.equal(
      result.days,
      7
    );
  }
);

test(
  "Rejects requests exceeding seven days",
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
  "Rejects excessive budget decimals",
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
// PRICE AND BUDGET VALIDATION
// ============================================

test(
  "Calculates marketplace totals from actual prices",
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
      result.validation_version,
      2
    );

    assert.equal(
      result.ingredient_consistency_verified,
      true
    );
  }
);

test(
  "Rejects required ingredients exceeding budget",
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

// ============================================
// SCHEDULE COMPLETENESS
// ============================================

test(
  "Rejects incomplete day schedules",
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
  "Rejects duplicate days",
  () => {
    const plan =
      makePlan();

    plan.days.push(
      structuredClone(
        plan.days[0]
      )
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
  "Rejects missing meal types",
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

// ============================================
// PRODUCT VALIDATION
// ============================================

test(
  "Rejects unknown marketplace product IDs",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients[0]
      .product_id =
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
  "Rejects incorrect ingredient selling units",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients[0]
      .unit = "pieces";

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "INVALID_INGREDIENT_UNIT"
      )
    );
  }
);

test(
  "Rejects insufficient marketplace stock",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients[0]
      .quantity = 100;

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
  "Rejects duplicate ingredients within one meal",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients.push(
        ingredient(
          products[0],
          1
        )
      );

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "DUPLICATE_MEAL_INGREDIENT"
      )
    );
  }
);

test(
  "Rejects external-only shopping plans",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients = [
        {
          source: "EXTERNAL",

          name: "Garlic",

          amount: "2 cloves"
        }
      ];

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
  "Preserves external ingredient information",
  () => {
    const result =
      validateGeneratedPlan(
        makePlan(),

        makeRequest(),

        products
      );

    assert.deepEqual(
      result.missing_ingredients,
      ["Garlic"]
    );

    assert.equal(
      result.includes_delivery,
      false
    );
  }
);

test(
  "Rejects known marketplace products marked external",
  () => {
    const plan =
      makePlan();

    plan.days[0]
      .meals[0]
      .ingredients.push({
        source: "EXTERNAL",

        name: "Ampalaya",

        amount: "1 kg"
      });

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "MARKETPLACE_INGREDIENT_MISMATCH"
      )
    );
  }
);

// ============================================
// INGREDIENT CONSOLIDATION
// ============================================

test(
  "Combines repeated ingredients across meals",
  () => {
    const plan = {
      title:
        "One Day Meal Plan",

      days: [
        {
          day: 1,

          meals: [
            makeMeal(
              "BREAKFAST",

              [
                ingredient(
                  products[1],
                  0.25
                )
              ]
            ),

            makeMeal(
              "LUNCH",

              [
                ingredient(
                  products[1],
                  0.5
                )
              ]
            ),

            makeMeal(
              "DINNER",

              [
                ingredient(
                  products[1],
                  0.25
                )
              ]
            )
          ]
        }
      ]
    };

    const result =
      validateGeneratedPlan(
        plan,

        makeRequest({
          meals: [
            "BREAKFAST",
            "LUNCH",
            "DINNER"
          ]
        }),

        products
      );

    assert.equal(
      result.shopping_list.length,
      1
    );

    assert.equal(
      result.shopping_list[0]
        .required_quantity,
      1
    );

    assert.equal(
      result.shopping_list[0]
        .quantity,
      1
    );

    assert.equal(
      result.estimated_total,
      79.98
    );
  }
);

test(
  "Rounds consolidated quantities to whole purchasing units",
  () => {
    const days = [
      {
        day: 1,

        meals: [
          makeMeal(
            "LUNCH",

            [
              ingredient(
                products[1],
                1.25
              )
            ]
          )
        ]
      }
    ];

    const result =
      deriveShoppingList(
        days,
        products
      );

    assert.equal(
      result.recommendations[0]
        .quantity,
      2
    );

    assert.equal(
      result.requirements[0]
        .required_quantity,
      1.25
    );
  }
);

test(
  "Respects minimum purchasing quantity",
  () => {
    const catalog = [
      {
        ...products[0],

        minimum_order_quantity: 3
      }
    ];

    const days = [
      {
        day: 1,

        meals: [
          makeMeal(
            "LUNCH",

            [
              ingredient(
                catalog[0],
                0.5
              )
            ]
          )
        ]
      }
    ];

    const result =
      deriveShoppingList(
        days,
        catalog
      );

    assert.equal(
      result.recommendations[0]
        .quantity,
      3
    );
  }
);

test(
  "Combines fractional quantities without floating point errors",
  () => {
    const days = [
      {
        day: 1,

        meals: [
          makeMeal(
            "BREAKFAST",

            [
              ingredient(
                products[1],
                0.1
              )
            ]
          ),

          makeMeal(
            "LUNCH",

            [
              ingredient(
                products[1],
                0.2
              )
            ]
          ),

          makeMeal(
            "DINNER",

            [
              ingredient(
                products[1],
                0.7
              )
            ]
          )
        ]
      }
    ];

    const result =
      deriveShoppingList(
        days,
        products
      );

    assert.equal(
      result.requirements[0]
        .required_quantity,
      1
    );

    assert.equal(
      result.recommendations[0]
        .quantity,
      1
    );
  }
);

// ============================================
// ORIGINAL BUG REGRESSION TEST
// ============================================

test(
  "Original missing ampalaya scenario is rejected as over budget",
  () => {
    const plan = {
      title:
        "Regression Meal Plan",

      days: [
        {
          day: 1,

          meals: [
            makeMeal(
              "BREAKFAST",

              [
                ingredient(
                  products[0],
                  1
                ),

                ingredient(
                  products[1],
                  0.25
                )
              ]
            ),

            makeMeal(
              "LUNCH",

              [
                ingredient(
                  products[3],
                  2
                ),

                ingredient(
                  products[1],
                  0.25
                )
              ]
            ),

            makeMeal(
              "DINNER",

              [
                ingredient(
                  products[2],
                  1
                ),

                ingredient(
                  products[1],
                  0.5
                )
              ]
            )
          ]
        }
      ]
    };

    const request =
      makeRequest({
        budget: 300,

        meals: [
          "BREAKFAST",
          "LUNCH",
          "DINNER"
        ]
      });

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        request,

        products
      ),

      hasCode(
        "MEAL_PLAN_OVER_BUDGET"
      )
    );

    const accepted =
      validateGeneratedPlan(
        plan,

        {
          ...request,

          budget: 350
        },

        products
      );

    assert.equal(
      accepted.estimated_total,
      329.98
    );

    assert.equal(
      accepted.shopping_list.length,
      4
    );
  }
);

test(
  "Financial notes use backend-calculated totals",
  () => {
    const result =
      validateGeneratedPlan(
        makePlan(),

        makeRequest(),

        products
      );

    assert.ok(
      result.notes.some(
        note =>
          note.includes(
            "PHP 149.98"
          )
      )
    );
  }
);

test(
  "Rejects model-generated independent shopping lists",
  () => {
    const plan =
      makePlan();

    plan.shopping_list = [];

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN"
      )
    );
  }
);

test(
  "Rejects model-generated financial notes",
  () => {
    const plan =
      makePlan();

    plan.notes = [
      "Total cost is PHP 1."
    ];

    assert.throws(
      () => validateGeneratedPlan(
        plan,

        makeRequest(),

        products
      ),

      hasCode(
        "INVALID_MEAL_PLAN"
      )
    );
  }
);

// ============================================
// AUTHORIZATION
// ============================================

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
