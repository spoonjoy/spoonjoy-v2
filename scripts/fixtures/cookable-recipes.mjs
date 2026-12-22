// Two full-length recipes, written for Spoonjoy, that the print and cook-view tests use instead of one-line
// samples: a long one (a weekend lasagne: 14 steps, many ingredients, several sentences a step) and a medium one
// (a weeknight curry: 8 steps). The QA kitchen seed (scripts/seed-qa-kitchen.mjs) puts both in qa_kitchen_friend's
// kitchen, and the unit tests render them, so paper is checked on the recipes a person actually prints.

/** @typedef {{ quantity: number | null, unit: string, name: string }} FixtureIngredient */
/** @typedef {{ stepNum: number, stepTitle: string, description: string, duration: number | null, ingredients: FixtureIngredient[], usesSteps?: number[] }} FixtureStep */
/** @typedef {{ id: string, title: string, description: string, servings: string, steps: FixtureStep[] }} FixtureRecipe */

/** @type {FixtureRecipe} */
export const LONG_RECIPE = {
  id: "qa-kitchen-recipe-lasagne",
  title: "Sunday Beef and Pork Lasagne",
  description: "A slow ragù, a proper béchamel and fresh sheets, built the afternoon before you need it.",
  servings: "8",
  steps: [
    {
      stepNum: 1,
      stepTitle: "Prepare the soffritto",
      description: "Peel the onion and carrots and trim the celery. Chop all three into a fine, even dice, about the size of a lentil, so they melt into the sauce rather than sitting in it as chunks. Peel and finely slice the garlic and keep it separate.",
      duration: 15,
      ingredients: [
        { quantity: 1, unit: "large", name: "onion" },
        { quantity: 2, unit: "medium", name: "carrots" },
        { quantity: 2, unit: "stalks", name: "celery" },
        { quantity: 4, unit: "cloves", name: "garlic" },
      ],
    },
    {
      stepNum: 2,
      stepTitle: "Render the pancetta",
      description: "Set a large heavy casserole over a medium heat with the olive oil. Add the pancetta and let it cook slowly, stirring now and then, until the fat has run and the edges are golden. Lift it out with a slotted spoon and leave the fat in the pan.",
      duration: 8,
      ingredients: [
        { quantity: 2, unit: "tbsp", name: "olive oil" },
        { quantity: 150, unit: "g", name: "pancetta" },
      ],
    },
    {
      stepNum: 3,
      stepTitle: "Brown the meat",
      description: "Turn the heat up. Add the beef and pork in two batches, breaking it apart with a wooden spoon and leaving it alone long enough to colour properly before you stir. Crowding the pan makes it steam, so be patient. Season each batch lightly with salt as it browns and set it aside with the pancetta.",
      duration: 15,
      ingredients: [
        { quantity: 500, unit: "g", name: "minced beef" },
        { quantity: 500, unit: "g", name: "minced pork" },
        { quantity: 1, unit: "tsp", name: "salt" },
      ],
    },
    {
      stepNum: 4,
      stepTitle: "Soften the vegetables",
      description: "Lower the heat to medium-low and add the butter, then the soffritto from step 1 with a pinch of salt. Cook it gently for a good twelve minutes, until it is soft, sweet and just beginning to catch. Add the garlic for the last two minutes.",
      duration: 14,
      ingredients: [
        { quantity: 30, unit: "g", name: "butter" },
        { quantity: 0.5, unit: "tsp", name: "salt" },
      ],
      usesSteps: [1],
    },
    {
      stepNum: 5,
      stepTitle: "Build the sauce",
      description: "Stir the tomato purée into the vegetables and cook it for two minutes until it darkens. Return the browned meat and pancetta, pour in the wine and let it bubble until the smell of alcohol has gone and the liquid has nearly disappeared.",
      duration: 8,
      ingredients: [
        { quantity: 2, unit: "tbsp", name: "tomato purée" },
        { quantity: 250, unit: "ml", name: "dry red wine" },
      ],
      usesSteps: [2, 3, 4],
    },
    {
      stepNum: 6,
      stepTitle: "Simmer the ragù",
      description: "Add the tomatoes, stock, milk, bay leaves and nutmeg, and bring everything to a bare simmer. Partly cover and cook for at least two and a half hours, stirring every twenty minutes and adding a splash of water if it looks dry. It is ready when it is thick, glossy and the fat is just starting to separate at the edges. Fish out the bay leaves and taste for salt and pepper.",
      duration: 150,
      ingredients: [
        { quantity: 800, unit: "g", name: "chopped tomatoes" },
        { quantity: 300, unit: "ml", name: "beef stock" },
        { quantity: 150, unit: "ml", name: "whole milk" },
        { quantity: 2, unit: "whole", name: "bay leaves" },
        { quantity: 0.25, unit: "tsp", name: "grated nutmeg" },
        { quantity: 0.5, unit: "tsp", name: "black pepper" },
      ],
      usesSteps: [5],
    },
    {
      stepNum: 7,
      stepTitle: "Cool the ragù",
      description: "Take the ragù off the heat and let it cool for at least thirty minutes, or overnight in the fridge. A cool sauce layers cleanly and won't make the pasta soggy before it bakes.",
      duration: 30,
      ingredients: [],
      usesSteps: [6],
    },
    {
      stepNum: 8,
      stepTitle: "Make the roux",
      description: "For the béchamel, melt the butter in a medium saucepan over a medium heat. Add the flour and stir constantly for two minutes, until it smells like biscuits but has not taken on any colour.",
      duration: 4,
      ingredients: [
        { quantity: 75, unit: "g", name: "butter" },
        { quantity: 75, unit: "g", name: "plain flour" },
      ],
    },
    {
      stepNum: 9,
      stepTitle: "Finish the béchamel",
      description: "Pour in the warm milk a ladle at a time, whisking each addition smooth before adding the next. Once it is all in, let it bubble gently for five minutes, still whisking, until it coats the back of a spoon. Season with salt, white pepper and a little nutmeg, then press a sheet of baking paper onto the surface so no skin forms.",
      duration: 12,
      ingredients: [
        { quantity: 1, unit: "l", name: "whole milk" },
        { quantity: 0.5, unit: "tsp", name: "salt" },
        { quantity: 0.25, unit: "tsp", name: "white pepper" },
        { quantity: 0.25, unit: "tsp", name: "grated nutmeg" },
      ],
      usesSteps: [8],
    },
    {
      stepNum: 10,
      stepTitle: "Heat the oven and prepare the dish",
      description: "Heat the oven to 180°C (160°C fan). Butter a deep baking dish of about 30 by 22 centimetres, and grate the parmesan.",
      duration: 5,
      ingredients: [
        { quantity: 10, unit: "g", name: "butter" },
        { quantity: 100, unit: "g", name: "parmesan" },
      ],
    },
    {
      stepNum: 11,
      stepTitle: "Layer the lasagne",
      description: "Spread a thin layer of ragù over the base of the dish, then cover it with a single layer of pasta sheets, breaking them to fit. Add a quarter of the remaining ragù, a quarter of the béchamel and a handful of the parmesan. Repeat to make four layers, finishing with béchamel.",
      duration: 15,
      ingredients: [
        { quantity: 375, unit: "g", name: "fresh lasagne sheets" },
      ],
      usesSteps: [7, 9, 10],
    },
    {
      stepNum: 12,
      stepTitle: "Top with cheese",
      description: "Tear the mozzarella over the top and scatter on the last of the parmesan. If you are making it ahead, cover it and chill it now for up to a day; give it ten extra minutes in the oven from cold.",
      duration: 3,
      ingredients: [
        { quantity: 125, unit: "g", name: "mozzarella" },
      ],
      usesSteps: [11],
    },
    {
      stepNum: 13,
      stepTitle: "Bake",
      description: "Bake for forty to forty-five minutes, until the top is blistered and deeply golden and the sauce is bubbling up at the edges. If the top browns too quickly, lay a sheet of foil loosely over it.",
      duration: 45,
      ingredients: [],
      usesSteps: [12],
    },
    {
      stepNum: 14,
      stepTitle: "Rest and serve",
      description: "Let the lasagne rest for fifteen minutes before cutting, so the layers set and each slice holds its shape. Scatter over the basil leaves and serve with a sharp green salad.",
      duration: 15,
      ingredients: [
        { quantity: 1, unit: "handful", name: "basil leaves" },
      ],
      usesSteps: [13],
    },
  ],
};

/** @type {FixtureRecipe} */
export const MEDIUM_RECIPE = {
  id: "qa-kitchen-recipe-chickpea-curry",
  title: "Weeknight Chickpea Curry",
  description: "A spiced tomato and coconut curry that comes together in about forty minutes.",
  servings: "4",
  steps: [
    {
      stepNum: 1,
      stepTitle: "Start the rice",
      description: "Rinse the rice until the water runs clear, then cook it with the water and a pinch of salt, covered, on the lowest heat for twelve minutes. Leave it covered off the heat until you serve.",
      duration: 20,
      ingredients: [
        { quantity: 300, unit: "g", name: "basmati rice" },
        { quantity: 450, unit: "ml", name: "water" },
      ],
    },
    {
      stepNum: 2,
      stepTitle: "Soften the onion",
      description: "Warm the oil in a wide pan over a medium heat and cook the onion with a pinch of salt for eight minutes, until soft and golden at the edges.",
      duration: 8,
      ingredients: [
        { quantity: 2, unit: "tbsp", name: "vegetable oil" },
        { quantity: 1, unit: "large", name: "onion" },
      ],
    },
    {
      stepNum: 3,
      stepTitle: "Add the aromatics",
      description: "Add the garlic, ginger and chilli and stir for a minute until fragrant.",
      duration: 1,
      ingredients: [
        { quantity: 3, unit: "cloves", name: "garlic" },
        { quantity: 1, unit: "tbsp", name: "grated ginger" },
        { quantity: 1, unit: "whole", name: "green chilli" },
      ],
      usesSteps: [2],
    },
    {
      stepNum: 4,
      stepTitle: "Toast the spices",
      description: "Stir in the curry powder, cumin and turmeric and cook for another minute, adding a splash of water if they start to stick.",
      duration: 1,
      ingredients: [
        { quantity: 2, unit: "tbsp", name: "curry powder" },
        { quantity: 1, unit: "tsp", name: "ground cumin" },
        { quantity: 0.5, unit: "tsp", name: "ground turmeric" },
      ],
    },
    {
      stepNum: 5,
      stepTitle: "Simmer",
      description: "Add the tomatoes, coconut milk and chickpeas. Bring to a simmer and cook for fifteen minutes, stirring now and then, until thickened.",
      duration: 15,
      ingredients: [
        { quantity: 400, unit: "g", name: "chopped tomatoes" },
        { quantity: 400, unit: "ml", name: "coconut milk" },
        { quantity: 2, unit: "cans", name: "chickpeas" },
      ],
    },
    {
      stepNum: 6,
      stepTitle: "Wilt the spinach",
      description: "Stir in the spinach a handful at a time until it has all wilted.",
      duration: 2,
      ingredients: [
        { quantity: 150, unit: "g", name: "baby spinach" },
      ],
    },
    {
      stepNum: 7,
      stepTitle: "Season",
      description: "Squeeze in the lime juice and season with salt. Taste, and add more lime or chilli if it needs it.",
      duration: null,
      ingredients: [
        { quantity: 1, unit: "whole", name: "lime" },
        { quantity: 1, unit: "tsp", name: "salt" },
      ],
    },
    {
      stepNum: 8,
      stepTitle: "Serve",
      description: "Fluff the rice with a fork and serve it with the curry, scattered with coriander.",
      duration: null,
      ingredients: [
        { quantity: 1, unit: "small bunch", name: "coriander" },
      ],
      usesSteps: [1, 7],
    },
  ],
};
