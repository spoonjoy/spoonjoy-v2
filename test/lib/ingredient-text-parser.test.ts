import { describe, expect, it } from 'vitest'
import { UNIT_NAMES, foodNutritionFor, formatAmount, ingredientLine, resolveUnit, unitBesideName } from '~/domains/food-knowledge'
import { MEASURED_UNIT_WRITTEN, namedAsTyped, parseIngredientLine, parseIngredientText } from '~/lib/ingredient-text-parser'

// The same cases as the native editor's IngredientTextParserTests (spoonjoy-apple), so the web
// fallback and the native parser agree line for line.

const parsed = (line: string) => parseIngredientLine(line)

describe('rule-based ingredient text parser', () => {
  it('turns a pasted block into one row per line', () => {
    expect(parseIngredientText('2 cups rice\n3 large eggs\n\n  \n1 tbsp soy sauce\r\n1 lb spaghetti\r2 tbsp kosher salt')).toEqual([
      { quantity: 2, unit: 'cup', ingredientName: 'rice' },
      { quantity: 3, unit: 'large', ingredientName: 'eggs' },
      { quantity: 1, unit: 'tbsp', ingredientName: 'soy sauce' },
      { quantity: 1, unit: 'lb', ingredientName: 'spaghetti' },
      { quantity: 2, unit: 'tbsp', ingredientName: 'kosher salt' },
    ])
    expect(parseIngredientText('   \n')).toEqual([])
  })

  it('reads fractions, mixed numbers, unicode fractions and decimals', () => {
    expect(parsed('1/2 cup milk')?.quantity).toBe(0.5)
    expect(parsed('3/4 cup milk')?.quantity).toBe(0.75)
    expect(parsed('1 1/2 cups flour')?.quantity).toBe(1.5)
    expect(parsed('1½ cups flour')?.quantity).toBe(1.5)
    expect(parsed('1 ½ cups flour')?.quantity).toBe(1.5)
    expect(parsed('½ tsp salt')?.quantity).toBe(0.5)
    expect(parsed('¼ tsp salt')?.quantity).toBe(0.25)
    expect(parsed('2.5 lb potatoes')?.quantity).toBe(2.5)
    expect(parsed('.5 cup milk')?.quantity).toBe(0.5)
    expect(parsed('4/2 cup milk')?.quantity).toBe(2)
    expect(parsed('1/0 cup milk')).toEqual({ quantity: 1, unit: 'whole', ingredientName: '1/0 cup milk' })
    expect(parsed('/2 cup milk')).toEqual({ quantity: 1, unit: 'whole', ingredientName: '/2 cup milk' })
    expect(parsed('1/2/3 cup milk')).toEqual({ quantity: 1, unit: 'whole', ingredientName: '1/2/3 cup milk' })
    expect(parsed('1.2.3 cup milk')).toEqual({ quantity: 1, unit: 'whole', ingredientName: '1.2.3 cup milk' })
    expect(parsed('2 1 cup milk')?.quantity).toBe(2)
    expect(parsed('1.5 1/2 cup milk')).toEqual({ quantity: 1.5, unit: 'whole', ingredientName: '1/2 cup milk' })
    expect(parsed('1/2 1/2 cup milk')).toEqual({ quantity: 0.5, unit: 'whole', ingredientName: '1/2 cup milk' })
  })

  it('keeps the lower number of a range', () => {
    expect(parsed('2-3 cups rice')?.quantity).toBe(2)
    expect(parsed('2 – 3 cups rice')?.quantity).toBe(2)
    expect(parsed('2 to 3 cups rice')).toEqual({ quantity: 2, unit: 'cup', ingredientName: 'rice' })
    expect(parsed('2 - cups rice')?.ingredientName).toBe('- cups rice')
  })

  it('ignores approximate words and list bullets', () => {
    expect(parsed('about 2 cups rice')?.quantity).toBe(2)
    expect(parsed('Approximately about 2 cups rice')?.ingredientName).toBe('rice')
    expect(parsed('approx. 2 cups rice')?.quantity).toBe(2)
    expect(parsed('~2 cups rice')?.quantity).toBe(2)
    expect(parsed('- 2 cups rice')?.ingredientName).toBe('rice')
    expect(parsed('• 2 cups rice')?.ingredientName).toBe('rice')
    expect(parsed('* - 2 cups rice')?.ingredientName).toBe('rice')
    expect(parsed('-rice')?.ingredientName).toBe('-rice')
  })

  it('normalizes units to singular standard forms', () => {
    const cases: Array<[string, string]> = [
      ['1 cups a', 'cup'], ['1 Tablespoons a', 'tbsp'], ['1 tbsp. a', 'tbsp'], ['1 teaspoon a', 'tsp'],
      ['1 ounces a', 'oz'], ['1 lbs a', 'lb'], ['1 pounds a', 'lb'], ['1 grams a', 'g'],
      ['1 kilograms a', 'kg'], ['1 millilitres a', 'ml'], ['1 liters a', 'l'], ['1 cloves a', 'clove'],
      ['1 pinches a', 'pinch'], ['1 dashes a', 'dash'], ['1 cans a', 'can'], ['1 slices a', 'slice'],
      ['1 pieces a', 'piece'], ['1 sticks a', 'stick'], ['1 bunches a', 'bunch'], ['1 sprigs a', 'sprig'],
      ['1 heads a', 'head'], ['1 pkg a', 'package'], ['1 Small a', 'small'], ['1 medium a', 'medium'], ['1 large a', 'large'],
    ]
    for (const [line, unit] of cases) expect(parsed(line)?.unit, line).toBe(unit)
  })

  it('uses whole for countable items and drops "of" after a unit', () => {
    expect(parsed('2 eggs')).toEqual({ quantity: 2, unit: 'whole', ingredientName: 'eggs' })
    expect(parsed('3 cloves of garlic')).toEqual({ quantity: 3, unit: 'clove', ingredientName: 'garlic' })
    expect(parsed('pinch of salt')).toEqual({ quantity: 1, unit: 'pinch', ingredientName: 'salt' })
    expect(parsed('2 cups Of rice')?.ingredientName).toBe('rice')
    expect(parsed('salt')).toEqual({ quantity: 1, unit: 'whole', ingredientName: 'salt' })
  })

  it('saves "whole" once when the line already counts with it', () => {
    const cases: Array<[string, number, string, string]> = [
      ['6 whole granny smith apples', 6, 'whole', 'granny smith apples'],
      ['1 whole egg', 1, 'whole', 'egg'],
      ['1 Whole chicken, about 4 lb', 1, 'whole', 'chicken, about 4 lb'],
      ['2-3 whole, peeled shallots', 2, 'whole', 'peeled shallots'],
      ['½ whole nutmeg', 0.5, 'whole', 'nutmeg'],
      // A unit after "whole" is still the unit.
      ['1 whole head of garlic', 1, 'head', 'garlic'],
      ['3 whole large eggs', 3, 'large', 'eggs'],
      ['2 whole cloves garlic', 2, 'clove', 'garlic'],
      ['2 whole cloves of garlic, crushed', 2, 'clove', 'garlic, crushed'],
    ]
    for (const [line, quantity, unit, ingredientName] of cases) {
      expect(parsed(line), line).toEqual({ quantity, unit, ingredientName })
    }
    expect(parsed('2 whole')).toBeNull()
  })

  it.each([
    'whole wheat tortillas', 'Whole Grains rolls', 'whole bean coffee', 'whole fat yogurts', 'whole milk ricotta',
    'whole peeled tomato', 'whole peeled San Marzano tomatoes', 'whole cranberry sauce', 'whole cloves', 'whole cloves, crushed',
  ])('keeps "whole" where it is part of the food: 5 %s', (food) => {
    const read = parsed(`5 ${food}`)!
    expect(read).toEqual({ quantity: 5, unit: 'whole', ingredientName: food })
    // What a cook reads, on a recipe and where units are shown as stored: the word once, and "5 whole cloves" never looks like garlic.
    expect(ingredientLine(formatAmount(read.quantity, read.unit), { unit: read.unit, name: read.ingredientName })).toBe(`5 ${food}`)
    expect(unitBesideName(read.unit, read.ingredientName)).toBe('')
  })

  it('keeps "whole" after another unit, and where no amount makes it a count', () => {
    expect(parsed('1 cup whole milk')).toEqual({ quantity: 1, unit: 'cup', ingredientName: 'whole milk' })
    expect(parsed('1 tsp whole peppercorns')).toEqual({ quantity: 1, unit: 'tsp', ingredientName: 'whole peppercorns' })
    expect(parsed('whole peppercorns')).toEqual({ quantity: 1, unit: 'whole', ingredientName: 'whole peppercorns' })
  })

  it('finds the same nutrition for a food whose own name starts with "whole"', () => {
    for (const food of ['whole milk', 'whole peeled tomato']) {
      const expected = foodNutritionFor(food)
      expect(expected, food).not.toBeNull()
      expect(foodNutritionFor(parsed(`1 ${food}`)!.ingredientName), food).toBe(expected)
    }
  })

  // "whole" is the only unit the reader adds by itself, so it is the only one it could repeat.
  it('never leaves a counted or size unit word in the name as well', () => {
    for (const unit of ['clove', 'pinch', 'dash', 'can', 'slice', 'piece', 'stick', 'bunch', 'sprig', 'head', 'package', 'small', 'medium', 'large']) {
      expect(parsed(`1 ${unit} thing`), unit).toEqual({ quantity: 1, unit, ingredientName: 'thing' })
    }
  })

  it.each([
    ['1 pound cake', 1, 'whole', 'pound cake'], ['2 pound cakes, sliced', 2, 'whole', 'pound cakes, sliced'], ['1 lb pound cake', 1, 'lb', 'pound cake'],
    ['2 pound cake flour', 2, 'lb', 'cake flour'], ['2 pounds cake', 2, 'lb', 'cake'],
    ['1 head cheese', 1, 'whole', 'head cheese'], ['1 head lettuce', 1, 'head', 'lettuce'],
    ['medium grain rice', 1, 'whole', 'medium grain rice'], ['1 cup medium grain rice', 1, 'cup', 'medium grain rice'],
    ['2 large pearl couscous', 2, 'whole', 'large pearl couscous'], ['2 small pearl onions', 2, 'small', 'pearl onions'], ['1 medium roast chicken', 1, 'medium', 'roast chicken'],
    ['2% milk', 1, 'whole', '2% milk'], ['2 cups 2% milk', 2, 'cup', '2% milk'], ['100% whole wheat bread', 1, 'whole', '100% whole wheat bread'],
    ['00 flour', 1, 'whole', '00 flour'], ['7up', 1, 'whole', '7up'], ['3-bean salad', 1, 'whole', '3-bean salad'], ['12 grain bread', 1, 'whole', '12 grain bread'],
    ['80/20 ground beef', 1, 'whole', '80/20 ground beef'], ['2 bean burritos', 2, 'whole', 'bean burritos'], ['0.5 cup milk', 0.5, 'cup', 'milk'],
    ['4 grain bowls', 4, 'whole', 'grain bowls'], ['5 spice packets', 5, 'whole', 'spice packets'], ['5 spice powder', 1, 'whole', '5 spice powder'],
    ['93/7 ground beef', 1, 'whole', '93/7 ground beef'], ['15 bean soup mix', 1, 'whole', '15 bean soup mix'], ['7 layer dip', 1, 'whole', '7 layer dip'],
    ['2 T bone steaks', 2, 'whole', 'T bone steaks'], ['2 T bone broth', 2, 'tbsp', 'bone broth'], ['2 bean salad', 2, 'whole', 'bean salad'], ['1 pound cake mix', 1, 'whole', 'pound cake mix'],
  ] as [string, number, string, string][])('tells a food named with a unit or a number from an amount: %s', (line, quantity, unit, ingredientName) => {
    expect(parsed(line)).toEqual({ quantity, unit, ingredientName })
  })

  it('keeps prep notes and modifiers in the name', () => {
    expect(parsed('1 cup flour, sifted')?.ingredientName).toBe('flour, sifted')
    expect(parsed('2 tbsp extra virgin olive oil')?.ingredientName).toBe('extra virgin olive oil')
  })

  it('skips lines without an ingredient name', () => {
    for (const line of ['', '   ', '2 cups', '2', '- ']) expect(parsed(line), JSON.stringify(line)).toBeNull()
  })

  // Every unit the unit table converts is one the parser reads: each name and abbreviation, in a
  // few real-looking lines, comes out as that unit's written form, which the table reads back.
  describe('reads every unit in the unit table', () => {
    const names = [...UNIT_NAMES]

    it('writes each measured unit in a form the unit table reads back as the same unit', () => {
      const slugs = new Set(UNIT_NAMES.values())
      expect(Object.keys(MEASURED_UNIT_WRITTEN).sort()).toEqual([...slugs].sort())
      for (const [slug, written] of Object.entries(MEASURED_UNIT_WRITTEN)) {
        expect(resolveUnit(written), written).toMatchObject({ slug })
      }
    })

    it.each(names)('reads "%s"', (name, slug) => {
      const unit = MEASURED_UNIT_WRITTEN[slug]
      expect(parsed(`2 ${name} chicken stock`), name).toEqual({ quantity: 2, unit, ingredientName: 'chicken stock' })
      expect(parsed(`1 1/2 ${name} of milk`), name).toEqual({ quantity: 1.5, unit, ingredientName: 'milk' })
      expect(parsed(`½ ${name.toUpperCase()} flour, sifted`), name).toEqual({ quantity: 0.5, unit, ingredientName: 'flour, sifted' })
      const dotted = name.replace(/(\S+)$/, '$1.')
      expect(parsed(`- about 3 ${dotted} water`), dotted).toEqual({ quantity: 3, unit, ingredientName: 'water' })
    })

    it('reads the lines cooks write', () => {
      const cases: Array<[string, { quantity: number; unit: string; ingredientName: string }]> = [
        ['1 quart chicken stock', { quantity: 1, unit: 'qt', ingredientName: 'chicken stock' }],
        ['2 qts stock', { quantity: 2, unit: 'qt', ingredientName: 'stock' }],
        ['1 tbsp oil', { quantity: 1, unit: 'tbsp', ingredientName: 'oil' }],
        ['½ cup flour', { quantity: 0.5, unit: 'cup', ingredientName: 'flour' }],
        ['3 cloves garlic', { quantity: 3, unit: 'clove', ingredientName: 'garlic' }],
        ['8 fl oz cream', { quantity: 8, unit: 'fl oz', ingredientName: 'cream' }],
        ['1 pint milk', { quantity: 1, unit: 'pt', ingredientName: 'milk' }],
        ['1 gallon water', { quantity: 1, unit: 'gal', ingredientName: 'water' }],
        ['2 dl cream', { quantity: 2, unit: 'dl', ingredientName: 'cream' }],
        ['1 UK pint ale', { quantity: 1, unit: 'imperial pint', ingredientName: 'ale' }],
        ['500 mg saffron', { quantity: 500, unit: 'mg', ingredientName: 'saffron' }],
        ['1 kilo potatoes', { quantity: 1, unit: 'kg', ingredientName: 'potatoes' }],
        ['2 T butter', { quantity: 2, unit: 'tbsp', ingredientName: 'butter' }],
      ]
      for (const [line, expected] of cases) expect(parsed(line), line).toEqual(expected)
    })
  })
})

describe("an AI reading, named in the cook's words", () => {
  const named = (line: string, unit: string, ingredientName: string) => {
    const [read] = namedAsTyped([{ quantity: 2, unit, ingredientName }], line)
    return [read!.unit, read!.ingredientName]
  }
  const names = (text: string, read: [number, string][]) =>
    namedAsTyped(read.map(([quantity, ingredientName]) => ({ quantity, unit: 'cup', ingredientName })), text)
      .map(({ ingredientName }) => ingredientName)

  it.each([
    ['2 whole wheat tortillas', 'whole', 'wheat tortillas', 'whole', 'whole wheat tortillas'],
    ['2 whole-wheat tortillas', 'whole', 'whole wheat tortilla', 'whole', 'whole-wheat tortillas'],
    ['2 whole wheat pitas', 'piece', 'whole wheat pita', 'whole', 'whole wheat pitas'],
    ['2 whole milk cartons', 'carton', 'milk', 'carton', 'whole milk'],
    ['2 cups whole milk', 'cup', 'milk', 'cup', 'whole milk'],
    ['1 whole milk (2 ounces)', 'oz', 'milk', 'oz', 'whole milk'],
    ['whole milk', 'whole', 'milk', 'whole', 'whole milk'],
    ['- whole wheat bread', 'whole', 'wheat bread', 'whole', 'whole wheat bread'],
    ['1 cup plus 2 tablespoons whole milk', 'cup', 'milk', 'cup', 'whole milk'],
    ['2 cans whole peeled tomatoes', 'can', 'peeled tomatoes', 'can', 'whole peeled tomatoes'],
    ['2 whole cloves', 'clove', 'clove', 'whole', 'whole cloves'],
  ])('puts back the "whole" of the food: %s, read as %s / %s', (line, unit, name, expectedUnit, expectedName) => {
    expect(named(line, unit, name)).toEqual([expectedUnit, expectedName])
  })

  it.each([
    ['2 whole eggs', 'whole', 'whole eggs', 'whole', 'eggs'],
    ['2 whole apples', 'piece', 'apple', 'whole', 'apples'],
    ['2 whole chicken legs, skinned', 'whole', 'whole chicken legs', 'whole', 'chicken legs'],
    ['1 whole chicken (2 lb)', 'lb', 'whole chicken', 'lb', 'whole chicken'],
    ['1 tsp whole peppercorns', 'tsp', 'whole peppercorn', 'tsp', 'whole peppercorns'],
    ['whole peppercorns', 'whole', 'whole peppercorns', 'whole', 'whole peppercorns'],
    ['salt and whole peppercorns', 'whole', 'whole peppercorns', 'whole', 'whole peppercorns'],
    ['2 x whole chickens', 'whole', 'chickens', 'whole', 'chickens'],
    ['2 whole cloves garlic', 'clove', 'garlic', 'clove', 'garlic'],
    ['2 whole garlic cloves', 'clove', 'garlic', 'clove', 'garlic'],
  ])('keeps a "whole" that counts out of the name, and no other: %s, read as %s / %s', (line, unit, name, expectedUnit, expectedName) => {
    expect(named(line, unit, name)).toEqual([expectedUnit, expectedName])
  })

  it.each([
    ['2 pound cakes', 'lb', 'cake', 'whole', 'pound cakes'],
    ['2 pound cake', 'lb', 'pound cake', 'whole', 'pound cake'],
    ['2 lb pound cake', 'lb', 'cake', 'lb', 'pound cake'],
    ['2 pound cake flour', 'lb', 'cake flour', 'lb', 'cake flour'],
    ['2 head cheese', 'whole', 'cheese, head', 'whole', 'head cheese'],
    ['2 head cheese', 'head', 'cheese', 'whole', 'head cheese'],
    ['2 cups medium grain rice', 'cup', 'grain rice', 'cup', 'medium grain rice'],
    ['2 lb 80% lean ground beef', 'lb', 'ground beef, 80% lean', 'lb', '80% lean ground beef'],
    ['2 cups 2% milk', 'cup', 'milk', 'cup', '2% milk'],
    ['2 100% whole wheat rolls', 'whole', 'wheat rolls', 'whole', '100% whole wheat rolls'],
    ['2 slices pound cake', 'whole', 'slice of pound cake', 'slice', 'pound cake'],
    ['2 slices pound cake', 'whole', 'slice pound cake', 'slice', 'pound cake'],
    ['2 cans three bean salad', 'whole', 'can three bean salad', 'can', 'three bean salad'],
    ['2 cloves garlic', 'whole', 'garlic, clove', 'clove', 'garlic'],
    ['2 cloves garlic, minced', 'whole', 'garlic', 'clove', 'garlic'],
    ['2 large eggs', 'whole', 'large eggs', 'large', 'eggs'],
    ['2 large eggs', 'whole', 'egg', 'large', 'eggs'],
    ['2 large eggs', 'whole', 'large', 'whole', 'large'],
    ['2 onions, red', 'whole', 'onions, yellow', 'whole', 'onions, yellow'],
    ['2 cups milk, cream', 'cup', 'cream, milk', 'cup', 'cream, milk'],
    ['2 cups 00 flour', 'cup', 'flour', 'cup', '00 flour'],
    ['2 cups butter (softened)', 'cup', 'butter, softened', 'cup', 'butter (softened)'],
    ['2 cups butter (softened)', 'cup', 'butter (softened)', 'cup', 'butter (softened)'],
    ['2 cups butter, softened', 'cup', 'butter (softened)', 'cup', 'butter, softened'],
    ['2 cups butter (softened, cubed)', 'cup', 'butter (softened, cubed)', 'cup', 'butter (softened, cubed)'],
    ['2 cups (packed) brown sugar', 'cup', 'brown sugar, packed', 'cup', 'brown sugar, packed'],
    ['2 cans [drained] chickpeas', 'can', 'chickpeas, drained', 'can', 'chickpeas, drained'],
    ['2 pound cake donuts', 'lb', 'cake donuts', 'lb', 'cake donuts'],
    ['1 medium enchilada sauce', 'whole', 'medium enchilada sauce', 'whole', 'medium enchilada sauce'],
    ['1 medium egg noodles', 'whole', 'medium egg noodles', 'whole', 'medium egg noodles'],
    ['2 lb 80/20 ground beef', 'lb', 'ground beef', 'lb', '80/20 ground beef'],
    ['2 T bone steaks', 'whole', 'T bone steaks', 'whole', 'T bone steaks'],
    ['2 T bone broth', 'tbsp', 'bone broth', 'tbsp', 'bone broth'],
    ['1 bean soup', 'whole', 'bean soup', 'whole', 'bean soup'],
    ['1 can opener', 'whole', 'can opener', 'whole', 'can opener'],
    ['1 medium salsa', 'whole', 'medium salsa', 'whole', 'medium salsa'],
    ['1 medium roast ground coffee', 'whole', 'medium roast ground coffee', 'whole', 'medium roast ground coffee'],
    ['1 stick blender', 'whole', 'stick blender', 'whole', 'stick blender'],
    ['1 Head & Shoulders shampoo', 'whole', 'Head & Shoulders shampoo', 'whole', 'Head & Shoulders shampoo'],
    ['2 t bone steaks', 'whole', 'bone steaks', 'whole', 'bone steaks'],
    ['2 cup noodles', 'whole', 'cup noodles', 'whole', 'cup noodles'],
    ['2 gallon freezer bags', 'whole', 'gallon freezer bags', 'whole', 'gallon freezer bags'],
    ['2 grain bowls', 'whole', 'grain bowl', 'whole', 'grain bowls'],
    ['🍋, 🥑', 'whole', '🍋, 🥑', 'whole', '🍋, 🥑'],
  ])('tells the unit from the food as the line does: %s, read as %s / %s', (line, unit, name, expectedUnit, expectedName) => {
    expect(named(line, unit, name)).toEqual([expectedUnit, expectedName])
  })

  type Reading = [number, string, string]
  it.each([
    ['2% milk', [[3, 'cup', 'milk']], [[1, 'whole', '2% milk']]],
    ['- 2% milk', [[1, 'l', '2% milk']], [[1, 'whole', '2% milk']]],
    ['7up', [[3, 'cup', '7up']], [[1, 'whole', '7up']]],
    ['2% milk\n3 eggs', [[2, 'cup', 'milk'], [3, 'whole', 'egg']], [[1, 'whole', '2% milk'], [3, 'whole', 'eggs']]],
    ['2% milk (3 cups)', [[3, 'cup', '2% milk']], [[3, 'cup', '2% milk']]],
    ['2% milk, half gallon', [[0.5, 'gal', '2% milk']], [[0.5, 'gal', '2% milk']]],
    ['2% milk gallon', [[1, 'gal', '2% milk']], [[1, 'gal', '2% milk']]],
    ['2% milk, 1 gallon', [[1, 'gal', '2% milk']], [[1, 'gal', '2% milk']]],
    ['80/20 ground beef, 2 lbs', [[2, 'lb', '80/20 ground beef']], [[2, 'lb', '80/20 ground beef']]],
    ['00 flour, 500 g\n3 eggs', [[500, 'g', '00 flour'], [3, 'whole', 'egg']], [[500, 'g', '00 flour'], [3, 'whole', 'eggs']]],
    ['2% milk, couple of onions', [[1, 'l', '2% milk'], [2, 'whole', 'onions']], [[1, 'whole', '2% milk'], [2, 'whole', 'onions']]],
    ['2% milk, loaf of bread', [[1, 'whole', '2% milk'], [1, 'loaf', 'bread']], [[1, 'whole', '2% milk'], [1, 'loaf', 'bread']]],
    ['2 lb apples (about 6)', [[6, 'whole', 'apples']], [[6, 'whole', 'apples']]],
    ['4 slices pound cake (1 whole)', [[1, 'whole', 'pound cake']], [[1, 'whole', 'pound cake']]],
    ['7up x2', [[2, 'whole', '7up']], [[2, 'whole', '7up']]],
    ['3-bean salad (x2)', [[2, 'whole', '3-bean salad']], [[2, 'whole', '3-bean salad']]],
    ['2% milk, 2 half gallons', [[2, 'half gallon', '2% milk']], [[2, 'half gallon', '2% milk']]],
    ['7up, 2 bottles', [[2, 'whole', '7up']], [[2, 'whole', '7up']]],
    ['2% milk', [[2, '%', 'milk']], [[1, 'whole', '2% milk']]],
    ['2% milk, carton', [[1, 'carton', '2% milk']], [[1, 'carton', '2% milk']]],
    ['80/20 ground beef family pack', [[1, 'family pack', '80/20 ground beef']], [[1, 'family pack', '80/20 ground beef']]],
    ['9 grain bread', [[9, 'grain', 'bread']], [[1, 'whole', '9 grain bread']]],
    ['1 onion\n1 large onion', [[1, 'whole', 'onions'], [1, 'large', 'onion']], [[1, 'whole', 'onion'], [1, 'large', 'onion']]],
    ['80/20 ground beef, two pounds', [[2, 'lb', '80/20 ground beef']], [[2, 'lb', '80/20 ground beef']]],
    ['2% milk\ntwo onions\na pinch of salt', [[1, 'l', '2% milk'], [2, 'whole', 'onion'], [1, 'pinch', 'salt']], [[1, 'whole', '2% milk'], [2, 'whole', 'onions'], [1, 'pinch', 'salt']]],
    ['medium salsa', [[1, 'whole', 'medium salsa']], [[1, 'whole', 'medium salsa']]],
    ['gram flour', [[1, 'whole', 'gram flour']], [[1, 'whole', 'gram flour']]],
    ['3 eggs\n2 large eggs', [[3, 'whole', 'egg'], [2, 'large', 'egg']], [[3, 'whole', 'eggs'], [2, 'large', 'eggs']]],
    ['2 eggs\n2 large eggs', [[2, 'whole', 'egg']], [[2, 'whole', 'eggs']]],
    ['1 whole egg\n3 large eggs', [[1, 'whole', 'egg'], [3, 'whole', 'egg']], [[1, 'whole', 'egg'], [3, 'large', 'eggs']]],
    ['2 cups whole milk\n1 cup milk', [[2, 'cup', 'milk'], [1, 'cup', 'milk']], [[2, 'cup', 'whole milk'], [1, 'cup', 'milk']]],
    ['2% milk\nMilk 2 cups', [[2, 'cup', 'milk']], [[2, 'cup', 'milk']]],
    ['00 flour\nFlour, 500 g', [[500, 'g', 'flour']], [[500, 'g', 'flour']]],
    ['Onions, 3\nOnion powder, 1 tsp', [[3, 'whole', 'onions']], [[3, 'whole', 'onions']]],
    ['Milk, 2 cups\nWhole milk ricotta, 1 cup', [[2, 'cup', 'milk']], [[2, 'cup', 'milk']]],
    ['00 flour\n1 5-lb bag flour', [[1, 'whole', 'flour'], [5, 'lb', 'flour']], [[1, 'whole', 'flour'], [5, 'lb', 'flour']]],
    ['00 flour\n1,000 g flour', [[1, 'whole', 'flour'], [1000, 'g', 'flour']], [[1, 'whole', 'flour'], [1000, 'g', 'flour']]],
    ['2% milk\n1 half gallon milk', [[1, 'whole', 'milk'], [0.5, 'gal', 'milk']], [[1, 'whole', 'milk'], [0.5, 'gal', 'milk']]],
    ['1 dozen eggs\n12 egg roll wrappers', [[12, 'whole', 'eggs']], [[12, 'whole', 'eggs']]],
    ['2 lb apples (about 6)\n6 apple cider donuts', [[6, 'whole', 'apples']], [[6, 'whole', 'apples']]],
    ['16 oz carton milk\n1 cup whole milk', [[1, 'carton', 'milk']], [[1, 'carton', 'milk']]],
    ['a couple of eggs\n2 large egg yolks', [[2, 'whole', 'eggs']], [[2, 'whole', 'eggs']]],
  ] as [string, Reading[], Reading[]][])('gives the amount and unit typed, and no other: %j', (text, read, expected) => {
    expect(namedAsTyped(read.map(([quantity, unit, ingredientName]) => ({ quantity, unit, ingredientName })), text)
      .map(({ quantity, unit, ingredientName }) => [quantity, unit, ingredientName])).toEqual(expected)
  })

  it.each([
    ['6 granny  smith apples', 'granny smith apple', 'granny smith apples'],
    ['1 granny smith apple', 'granny smith apples', 'granny smith apple'],
    ['2 blackberries', 'blackberry', 'blackberries'],
    ['2 bay leaves', 'bay leaf', 'bay leaves'],
    ['2 potatoes, peeled', 'potato, peeled', 'potatoes, peeled'],
    ['2 cups all-purpose flour', 'all purpose flour', 'all-purpose flour'],
    ['2 tbsp baker’s yeast', "baker's yeast", "baker's yeast"],
    ['2 Whole Foods chickens', 'Whole Foods chickens', 'Whole Foods chickens'],
    ['2 whole foods pizzas', 'whole foods pizza', 'whole foods pizzas'],
    ['2 whole egg mayonnaise', 'whole egg mayonnaise', 'whole egg mayonnaise'],
    ['2 whole earth peanut butter', 'whole earth peanut butter', 'whole earth peanut butter'],
    ['2 whole nut chocolate bars', 'whole nut chocolate bar', 'whole nut chocolate bars'],
    ['2 whole fruit popsicles', 'whole fruit popsicles', 'whole fruit popsicles'],
    ['2 cups skim or whole milk', 'milk', 'milk'],
    ['2 cups skim/whole milk', 'milk', 'milk'],
    ['2 Whole30 bars', 'Whole30 bars', 'Whole30 bars'],
    ['2 cups milk (2%)', 'milk (2%)', 'milk (2%)'],
    ['2 cups "00" flour', '"00" flour', '"00" flour'],
    ['2 tomatos', 'tomatoes', 'tomatoes'],
    ['2 cups milk, whole', 'whole milk', 'whole milk'],
    ['2 onions', 'whole', 'whole'],
    ['2 onions', '?', '?'],
  ])('takes the singular, plural and hyphens typed, and nothing else: %s, read as %s', (line, name, expected) => {
    expect(named(line, 'whole', name)[1]).toEqual(expected)
  })

  it.each([
    ['2 pieces ginger', 'ginger'], ['4 pcs chicken', 'chicken'], ['2 chicken pcs', 'chicken'], ['ginger', 'ginger'],
    ['1 chicken, cut into 2 pieces', 'chicken'], ['1 chicken, in halves', 'chicken'], ['2 ginger (2-inch piece)', 'ginger'], ['2 ginger, 2-inch piece', 'ginger'],
  ])('keeps the unit "piece" for %s', (line, name) => {
    expect(named(line, 'piece', name)).toEqual(['piece', name])
  })

  it.each([
    ['4 whole wheat pitas\r\n\n2 cups whole milk\n', [[4, 'wheat pita'], [2, 'milk']], ['whole wheat pitas', 'whole milk']],
    ['1/3 cup whole milk\n2 eggs', [[0.33, 'milk'], [2, 'egg']], ['whole milk', 'eggs']],
    ['Two whole wheat tortillas\n1 lemon', [[2, 'wheat tortillas'], [1, 'lemons']], ['whole wheat tortillas', 'lemon']],
    ['1 cup plus 2 tablespoons whole milk\n2 eggs', [[1.125, 'milk'], [2, 'egg']], ['whole milk', 'eggs']],
    ['whole wheat bread\n2 lemons', [[1, 'wheat bread'], [2, 'lemon']], ['whole wheat bread', 'lemons']],
    ['For the wraps\n2 whole wheat tortillas, 1 lemon', [[2, 'wheat tortillas'], [1, 'lemons']], ['whole wheat tortillas', 'lemon']],
    ['Whole wheat wraps\n2 whole wheat wraps', [[2, 'wheat wraps']], ['whole wheat wraps']],
    ['2 whole peeled potatoes & 1 tomato', [[2, 'peeled potatoes'], [1, 'tomato']], ['peeled potatoes', 'tomato']],
  ] as [string, [number, string][], string[]][])('names each food of several: %j', (text, read, expected) => {
    expect(names(text, read)).toEqual(expected)
  })

  it.each([
    ['1 cup milk\n2 cups whole milk', [[1, 'milk'], [2, 'whole milk']]],
    ['1 cup whole milk\nmilk for brushing', [[1, 'whole milk'], [1, 'milk']]],
    ['Whole milk pancakes (serves 4)\n1 cup milk\nsalt and pepper', [[1, 'milk'], [1, 'salt'], [1, 'pepper']]],
    ['a lemon\n1 lb lemons', [[1, 'lemon'], [1, 'lemons']]],
    ['1. 2 cups whole milk ricotta\n2. 1 cup milk', [[2, 'whole milk ricotta'], [1, 'milk']]],
    ['Tomato sauce\n4 tomatos', [[4, 'tomatoes']]],
    ['1 cup mlk\n2 cups whole milk ricotta', [[1, 'milk'], [2, 'whole milk ricotta']]],
  ] as [string, [number, string][]][])('leaves a food as read where another line could have named it: %j', (text, read) => {
    expect(names(text, read)).toEqual(read.map(([, name]) => name))
  })
})
