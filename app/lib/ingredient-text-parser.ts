import { UNIT_NAMES } from '~/domains/food-knowledge'
import type { ParsedIngredient } from '~/lib/ingredient-parse.server'

// A deterministic, offline ingredient parser: the web editor's fallback when AI parsing is
// unavailable, so typed ingredients are never dropped. It is a port of the native editor's
// `IngredientTextParser` (spoonjoy-apple, Sources/SpoonjoyCore/Features/RecipeEditor), which
// follows the rules of the AI parser's prompt, so web and native agree:
// - one ingredient per non-empty line; a comma inside a line stays in the name;
// - fractions, mixed numbers and unicode fractions become decimals, a range keeps its lower
//   number, and approximate words ("about", "~") and list bullets are dropped;
// - units become singular standard abbreviations, size words ("large") are units, and a line
//   with no unit word gets "whole", once: "1 whole egg" is 1 / whole / egg, while a "whole" that
//   names the food stays ("2 whole wheat tortillas", "whole milk"); "of" after a unit is dropped.
//   Measured units are every name in the unit table that converts amounts
//   (app/domains/food-knowledge/model/units.ts), so a unit Spoonjoy can convert is one the parser
//   reads, quarts and fluid ounces included;
// - a unit word or number that names the food stays in the name: "1 pound cake" is
//   1 / whole / pound cake, and "2% milk" is 1 / whole / 2% milk;
// - a line with no quantity is quantity 1 ("pinch of salt", "salt");
// - a line with no ingredient name ("2 cups") is skipped.

export const WHOLE_UNIT = 'whole'

/**
 * Foods whose own name starts with "whole": whole wheat, whole milk, whole bean coffee. "Whole
 * cloves" are the spice, unless the line goes on to say garlic.
 */
const NAMED_WHOLE = /^whole\s+(?:wheat|grains?|meal|milk|fat|rye|spelt|foods|earth|(?:fruit|nut)\s+[a-z]+|egg\s+mayo(?:nnaise)?|oats?|beans?|kernels?|berry|cranberry|peeled\s+(?:\S+\s+)*tomato(?:es)?|cloves?(?!.*\bgarlic\b))(?![\w-])/i

/**
 * What follows an amount, without a leading "whole" that only counts the food, since "whole" is
 * already the unit: "whole egg" is "egg", and "whole wheat tortillas" is unchanged.
 */
export function withoutCountingWhole(text: string): string {
  return NAMED_WHOLE.test(text) ? text : text.replace(/^whole(?:[\s,]+|$)/i, '')
}

/**
 * Foods whose own name starts with a word that is a unit elsewhere: "1 pound cake" is one cake.
 * "2 pound cake flour" is two pounds of cake flour.
 */
const NAMED_UNIT = /^(?:pound\s+cakes?(?!\s+(?:flour|yeast|crumbs?|batter|frosting|donuts?|doughnuts?)\b)|head\s+(?:cheese|&\s+shoulders)|can\s+openers?|stick\s+blenders?|T[\s-]bones?(?!\s+(?:broth|stock|marrow|meal)\b)|(?:small|medium|large)\s+(?:(?:grain(?:ed)?|curd|flake)\s+[a-z]+|pearl\s+(?:tapioca|couscous|barley))|medium\s+(?:salsa|(?:[a-z]+\s+)?sauce|egg\s+noodles|cheddar|sharp\s+(?:cheddar|cheese)|dry\s+(?:sherry|wine)|roast\s+(?:[a-z]+\s+)*coffee|firm\s+tofu))(?![\w-])/i

/** Foods whose own name starts with a number, which is no amount: 2% milk, 00 flour, 7up, 3-bean salad, 80/20 ground beef. */
const NAMED_NUMBER = /^(?:\d+(?:\.\d+)?\s*%|0+\s+\p{L}|7[\s-]?up\b|\d+-(?:bean|grain|spice|cheese|layer|seed)\b|\d+\s+grain\s+(?:bread|loaf|cereal|flour)\b|5\s+spice(?:\s+(?:powder|blend|mix|seasoning))?\s*(?=$|[,(])|(?:[3-9]|\d\d)\s+bean\s+(?:salad|soup|chili)\b|7\s+layer\s+(?:dip|salad|cake)\b|\d\d\/\d\d?\s+(?:lean\s+)?(?:ground|beef|chuck)\b)/iu

/** Whether the unit word that starts `text` belongs to the food's name. */
export const unitNamesFood = (text: string) => NAMED_UNIT.test(text)

/** Whether the number that starts `text` belongs to the food's name. */
export const numberNamesFood = (text: string) => NAMED_NUMBER.test(text)

const WORD = /\p{N}+(?:[./]\p{N}+)*|[\p{L}\p{M}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}]+)*/gu
const NUMBER_WORDS = new Map(Object.entries({
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, half: 0.5,
}))
const isAmountWord = (word: string) => /^\p{N}/u.test(word) || NUMBER_WORDS.has(word)

/** Units a model makes up for food that is only counted, where Spoonjoy writes "whole". */
const COUNTED_AS = /^(?:pieces?|each|items?|units?)$/i
const TYPED_PIECES = /\b(?:pieces?|pcs?|each|ea|items?|units?|chunks?)\b/i

/** Where one ingredient of a line ends and the next, which starts with its amount, begins. */
const NEXT_AMOUNT = /(?:[,;]\s+|\s(?:and|plus|&)\s+)(?=\p{N})/u

function wordsOf(line: string) {
  let end = 0
  return [...line.matchAll(WORD)].map((match) => {
    const gap = line.slice(end, match.index)
    end = match.index + match[0].length
    return { text: match[0], word: match[0].toLowerCase().replace(/’/g, "'"), start: match.index, end, gap }
  })
}

type Word = ReturnType<typeof wordsOf>[number]

function singularForms(word: string): string[] {
  return ([[/ies$/, 'y'], [/ves$/, 'f'], [/es$/, ''], [/s$/, '']] as const)
    .filter(([ending]) => ending.test(word))
    .map(([ending, singular]) => word.replace(ending, singular))
}

/** The same word, or one is the other's plural. A corrected misspelling is a different word. */
function sameWord(a: string, b: string): boolean {
  return a === b || singularForms(a).includes(b) || singularForms(b).includes(a)
}

/** A space or a hyphen between two words is the cook's; other punctuation stays as read. */
function joinAsTyped(read: string, typed: string): string {
  const join = /^(?:-|\s+)$/
  return join.test(read) && join.test(typed) ? typed.replace(/\s+/, ' ') : read
}

/** `ingredient` as `typed` says it, where `food`, its name without a leading "whole", starts at word `first`. */
function inTypedWords(ingredient: ParsedIngredient, food: Word[], typed: string, first: number, text: string): ParsedIngredient {
  const { ingredientName, quantity } = ingredient
  const words = wordsOf(typed)
  const lead = ingredientName.slice(0, food[0]!.start)
  const saysWhole = food[0]!.gap !== lead
  const name = food.map((read, at) => {
    const { text: written, word, gap } = words[first + at]!
    return (at > 0 ? joinAsTyped(read.gap, gap) : saysWhole ? '' : lead) + (word === read.word ? read.text : written)
  }).join('') + ingredientName.slice(food.at(-1)!.end)

  const whole = words[first - 1]?.word === 'whole' ? words[first - 1]! : undefined
  const before = words.slice(0, whole ? first - 1 : first)
  const counted = before.length > 0 && before.every(({ word }) => isAmountWord(word))
  // "1 ginger, 2-inch piece" is a piece; "4 whole pitas" and "6 apples" are whole ones.
  const onlyCounted = counted && first + food.length === words.length && !TYPED_PIECES.test(text) && sameAmount(amountOf(typed), quantity)
  const unit = onlyCounted && COUNTED_AS.test(ingredient.unit) ? WHOLE_UNIT : ingredient.unit

  // "1 cup skim or whole milk", or "skim/whole milk", is either one.
  if (whole && (before.at(-1)?.word === 'or' || (before.length > 0 && /[/-]/.test(whole.gap)))) return ingredient
  if (whole) {
    const phrase = typed.slice(whole.start).split(/[,;]|\s(?:and|plus|&)\s/)[0]!
    if (withoutCountingWhole(phrase) === phrase) {
      // "5 whole cloves" read as 5 / clove / cloves: the unit is the food again.
      const unitIsFood = food.some(({ word }) => sameWord(word, unit.toLowerCase()))
      return { ...ingredient, unit: unitIsFood ? WHOLE_UNIT : unit, ingredientName: `${whole.text}${joinAsTyped(' ', words[first]!.gap)}${name}` }
    }
    // A capital can be a brand's: "1 Whole Foods rotisserie chicken".
    if (counted && whole.text === 'whole' && unit.toLowerCase() === WHOLE_UNIT) return { ...ingredient, unit, ingredientName: name }
  }
  return { ...ingredient, unit, ingredientName: saysWhole ? `${lead}${name}` : name }
}

function amountOf(typed: string): number | undefined {
  const line = stripApproximateWords(stripLeadingMarkers(typed.trim()))
  if (numberNamesFood(line)) return undefined
  return leadingQuantity(line)?.[0] ?? NUMBER_WORDS.get(line.split(/\s/)[0]!.toLowerCase())
}

/**
 * Whether `typed` starts with a numeral that is its only amount. "a couple", "2% milk", the number of
 * a list ("1. 2 cups milk"), "1 5-lb bag flour", "1 half gallon milk" and "1,000 g flour" don't.
 */
function startsWithOnlyAmount(typed: string): boolean {
  const line = stripApproximateWords(stripLeadingMarkers(typed.trim()))
  return !numberNamesFood(line) && /^(?!\d+[.)]\s)[\p{N}.]/u.test(line) && !wordsOf(line).slice(1).some(({ word }) => isAmountWord(word))
}

/** The model rounds: "1/3 cup" comes back as 0.33. */
function sameAmount(typed: number | undefined, read: number): boolean {
  return typed !== undefined && Math.abs(typed - read) < 0.01
}

/** `text` without the unit it starts with ("slices pound cake", "slice of pound cake"), and that unit. */
function splitUnit(text: string): { unit: string; name: string } | undefined {
  const tokens = text.split(/\s+/)
  const found = leadingUnit(tokens)
  if (!found) return undefined
  const of = tokens[found[1]]?.toLowerCase() === 'of' ? 1 : 0
  return { unit: found[0], name: tokens.slice(found[1] + of).join(' ') }
}

/**
 * The model leaves the typed unit in the name: "slice of pound cake", "large eggs", "garlic, clove".
 * A measured unit it leaves there, or any unit with no amount, can be the food's own word: "2 cup
 * noodles", "medium salsa".
 */
function withoutTypedUnit(ingredient: ParsedIngredient, line: ParsedIngredient): ParsedIngredient {
  if (ingredient.unit.toLowerCase() !== WHOLE_UNIT || !(line.unit in COUNTED_UNIT_GROUPS) || !sameAmount(line.quantity, ingredient.quantity)) return ingredient
  const [, food, last] = /^(.+),\s*(\S+)$/.exec(ingredient.ingredientName) ?? []
  const split = food && splitUnit(last!)?.unit === line.unit ? { unit: line.unit, name: food } : splitUnit(ingredient.ingredientName)
  return split?.name && split.unit === line.unit ? { ...ingredient, ingredientName: split.name } : ingredient
}

/** `ingredient` with the unit and the start of the name that its typed `line` gives, where the two agree on the rest. */
function withTypedUnit(ingredient: ParsedIngredient, line: ParsedIngredient): ParsedIngredient {
  let { unit, ingredientName } = ingredient
  const typed = line.ingredientName
  const startsWith = (start: string) => typed.toLowerCase().startsWith(start.toLowerCase())
  if (unitNamesFood(typed)) {
    const { unit: taken, name } = splitUnit(typed) ?? { unit: '', name: typed }
    if (name.toLowerCase().startsWith(ingredientName.toLowerCase())) ingredientName = typed.slice(0, typed.length - name.length) + ingredientName
    if (startsWith(ingredientName) && splitUnit(unit)?.unit === taken) unit = line.unit
  }
  const [number] = (numberNamesFood(typed) && /^[\d./]+\s*%?[\s-]*/.exec(typed)) || ['']
  if (startsWith(number + ingredientName)) ingredientName = number + ingredientName
  // "9 grain bread" read as 9 / grain / bread.
  if (number && startsWith(`${number}${unit} ${ingredientName}`)) {
    ingredientName = `${number}${unit} ${ingredientName}`
    unit = WHOLE_UNIT
  }
  // "2 lb apples (about 6)" read as 6 / whole isn't 6 lb.
  if (unit.toLowerCase() === WHOLE_UNIT && startsWith(ingredientName) && sameAmount(line.quantity, ingredient.quantity)) unit = line.unit
  return { ...ingredient, unit, ingredientName }
}

/** A note after the food, "butter (softened)" or "butter, softened", the way it was typed: the model answers either. */
function withTypedNote(ingredient: ParsedIngredient, typed: string): ParsedIngredient {
  const name = ingredient.ingredientName
  const written = [name.replace(/,\s+([^(),]+)$/, ' ($1)'), name.replace(/\s+\(([^(),]+)\)$/, ', $1')].find((way) => typed.toLowerCase().includes(way.toLowerCase()))
  return { ...ingredient, ingredientName: written ?? name }
}

/** The model turns a name around: "ground beef, 80% lean" for "80% lean ground beef". */
function inTypedOrder(ingredient: ParsedIngredient, typed: string, words: Word[]): ParsedIngredient {
  const read = wordsOf(ingredient.ingredientName)
  if (read.length === 0 || !/,\s/.test(ingredient.ingredientName)) return ingredient
  for (let first = 0; first + read.length <= words.length; first += 1) {
    const run = words.slice(first, first + read.length)
    const phrase = typed.slice(run[0]!.start, run.at(-1)!.end)
    if (!/[,()[\]]/.test(phrase) && read.every(({ word }) => run.some((other) => sameWord(other.word, word)))) return { ...ingredient, ingredientName: phrase }
  }
  return ingredient
}

/** "2% milk" says no amount, and the model makes one up: a cup, a litre. "2% milk, half gallon" says one. */
function saysNoAmount({ ingredientName }: ParsedIngredient): boolean {
  return numberNamesFood(ingredientName) && !wordsOf(ingredientName).slice(1).some(({ word }) => isAmountWord(word) || UNIT_ALIASES.has(word))
}

/** Whether `row` gives the numbered food `named` the amount read: "2% milk, carton", "7up x2", "2% milk, 2 bottles". */
function typesAmount(row: string, { quantity, unit, ingredientName }: ParsedIngredient): boolean {
  const written = (word: string) => UNIT_ALIASES.get(word) ?? word
  const rest = row.replace(/^[\d.]+(?:\/\d+)?/.exec(ingredientName)![0], '')
  const words = wordsOf(rest)
  const unitWords = wordsOf(unit)
  if (unitWords.length > 0 && unitWords.every((read) => words.some(({ word }) => sameWord(written(word), written(read.word))))) return true
  return quantity !== 1 && [...rest.matchAll(/\p{N}+(?:[./]\p{N}+)*/gu)].some(([number]) => sameAmount(leadingQuantity(number)?.[0], quantity))
}

/** Each ingredient `text` lists, with its amount, or none where the line has none of its own or a sum like "1 cup plus 2 tbsp" gives it. */
function typedParts(text: string) {
  const parts: { row: string; typed: string; line: ParsedIngredient; words: Word[]; amount: number | undefined; clearAmount: boolean; noAmount: boolean }[] = []
  let inSum = false
  for (const row of text.trim().split(/[\r\n]+/)) {
    for (const typed of row.split(NEXT_AMOUNT)) {
      const line = parseIngredientLine(typed)
      const last = parts.at(-1)
      if (line) {
        const noAmount = line.quantity === 1 && line.unit === WHOLE_UNIT && saysNoAmount(line) && amountOf(typed) === undefined
        parts.push({ row, typed, line, words: wordsOf(typed), noAmount, amount: inSum || noAmount ? undefined : amountOf(typed) ?? 1, clearAmount: !inSum && startsWithOnlyAmount(typed) })
      } else if (last?.row === row) {
        // "2% milk, 1 gallon" gives the amount after the food.
        last.noAmount = false
      }
      inSum = line === null
    }
  }
  return parts
}

/**
 * An AI model's reading of `text`, with each food named in the words the cook typed. The model
 * sometimes takes the "whole" of "whole wheat" for the unit, and answers "apple" one time and
 * "apples" the next, which would list one line as two foods. A name stays as read when it wasn't
 * typed with its amount, or when it was typed in several places that would name it differently,
 * leaving out a line whose amount is another reading's.
 */
export function namedAsTyped(ingredients: ParsedIngredient[], text: string): ParsedIngredient[] {
  const parts = typedParts(text)
  const placesOf = ingredients.map((ingredient) => parts.flatMap((part) => {
    const { row, typed, line, words, amount, noAmount } = part
    const read = inTypedOrder(amountOf(typed) === undefined ? ingredient : withoutTypedUnit(ingredient, line), typed, words)
    const readWords = wordsOf(read.ingredientName)
    const food = readWords[0]?.word === 'whole' ? readWords.slice(1) : readWords
    if (food.length === 0) return []
    return words
      .map((_, first) => first)
      .filter((first) => first + food.length <= words.length && food.every(({ word }, at) => sameWord(words[first + at]!.word, word)))
      .map((first) => withTypedNote(withTypedUnit(inTypedWords(read, food, typed, first, text), line), typed))
      .map((named) => ({ part, amount, named: noAmount && numberNamesFood(named.ingredientName) && !typesAmount(row, named) ? { ...named, quantity: 1, unit: WHOLE_UNIT } : named }))
  }))
  const readFrom = new Set(placesOf.flatMap((places, at) =>
    places.filter(({ part }) => part.clearAmount && sameAmount(part.amount, ingredients[at]!.quantity)).map(({ part }) => part)))
  return ingredients.map((ingredient, at) => {
    const places = placesOf[at]!
    const oneLine = parts.length === 1
    const itsPlaces = oneLine ? places.slice(0, 1) : places.filter(({ amount }) => amount === undefined || sameAmount(amount, ingredient.quantity))
    const couldNameIt = places.filter(({ part, amount }) => oneLine || !readFrom.has(part) || sameAmount(amount, ingredient.quantity))
    const names = new Set(couldNameIt.map(({ named }) => named.ingredientName.toLowerCase()))
    const units = new Set(itsPlaces.map(({ named }) => named.unit.toLowerCase()))
    if (names.size !== 1 || itsPlaces.length === 0) return ingredient
    const { named } = itsPlaces[0]!
    return units.size === 1 ? named : { ...ingredient, ingredientName: named.ingredientName }
  })
}

const UNICODE_FRACTIONS: Record<string, number> = {
  '½': 0.5,
  '⅓': 1 / 3,
  '⅔': 2 / 3,
  '¼': 0.25,
  '¾': 0.75,
  '⅕': 0.2,
  '⅖': 0.4,
  '⅗': 0.6,
  '⅘': 0.8,
  '⅙': 1 / 6,
  '⅚': 5 / 6,
  '⅛': 0.125,
  '⅜': 0.375,
  '⅝': 0.625,
  '⅞': 0.875,
}

/**
 * How each measured unit in the unit table is written once parsed: the singular standard
 * abbreviation the AI parser's prompt asks for, which the unit table reads back as the same unit.
 */
export const MEASURED_UNIT_WRITTEN: Record<string, string> = {
  teaspoon: 'tsp',
  tablespoon: 'tbsp',
  'us-fluid-ounce': 'fl oz',
  cup: 'cup',
  'us-pint': 'pt',
  'us-quart': 'qt',
  'us-gallon': 'gal',
  'imperial-fluid-ounce': 'imperial fl oz',
  'imperial-pint': 'imperial pint',
  milliliter: 'ml',
  centiliter: 'cl',
  deciliter: 'dl',
  liter: 'l',
  milligram: 'mg',
  gram: 'g',
  kilogram: 'kg',
  ounce: 'oz',
  pound: 'lb',
}

/** Counted and loose units, which the unit table leaves alone because they don't convert. */
const COUNTED_UNIT_GROUPS: Record<string, string[]> = {
  clove: ['clove', 'cloves'],
  pinch: ['pinch', 'pinches'],
  dash: ['dash', 'dashes'],
  can: ['can', 'cans'],
  slice: ['slice', 'slices'],
  piece: ['piece', 'pieces'],
  stick: ['stick', 'sticks'],
  bunch: ['bunch', 'bunches'],
  sprig: ['sprig', 'sprigs'],
  head: ['head', 'heads'],
  package: ['package', 'packages', 'pkg'],
  // Size words are stored as the unit ("3 large eggs" is 3 / large / eggs), as Spoonjoy recipes do.
  small: ['small'],
  medium: ['medium'],
  large: ['large'],
}

const UNIT_ALIASES = new Map<string, string>([
  ...[...UNIT_NAMES].map(([name, slug]) => [name, MEASURED_UNIT_WRITTEN[slug]!] as const),
  ...Object.entries(COUNTED_UNIT_GROUPS).flatMap(([canonical, names]) => names.map((name) => [name, canonical] as const)),
])

/** The most words a unit name in the table has ("imperial fl oz"). */
const LONGEST_UNIT_WORDS = Math.max(...[...UNIT_ALIASES.keys()].map((name) => name.split(' ').length))

const APPROXIMATE_PREFIXES = ['approximately ', 'approx. ', 'approx ', 'about ', 'around ', '~']
const BULLETS = '-*•–—'

type Read = [value: number, rest: string]

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && /\s/.test(character)
}

function stripLeadingMarkers(line: string): string {
  let result = line
  while (result.length > 0 && BULLETS.includes(result[0]!) && (result.length === 1 || isWhitespace(result[1]))) {
    result = result.slice(1).trimStart()
  }
  return result
}

function stripApproximateWords(line: string): string {
  let result = line
  let changed = true
  while (changed) {
    changed = false
    for (const prefix of APPROXIMATE_PREFIXES) {
      if (result.toLowerCase().startsWith(prefix)) {
        result = result.slice(prefix.length).trim()
        changed = true
      }
    }
  }
  return result
}

/** Reads "1.5", "3/4", ".5" or a lone unicode fraction from the start of `text`. */
function readSimpleNumber(text: string): Read | null {
  const first = text[0]
  if (first !== undefined && first in UNICODE_FRACTIONS) return [UNICODE_FRACTIONS[first]!, text.slice(1)]
  const numeric = /^[0-9./]+/.exec(text)?.[0]
  if (!numeric) return null
  const rest = text.slice(numeric.length)
  const parts = numeric.split('/')
  if (parts.length === 2) {
    const numerator = Number(parts[0])
    const denominator = Number(parts[1])
    if (parts[0] !== '' && parts[1] !== '' && Number.isFinite(numerator) && Number.isFinite(denominator) && denominator !== 0) {
      return [numerator / denominator, rest]
    }
    return null
  }
  if (parts.length === 1) {
    const value = Number(numeric)
    return Number.isFinite(value) ? [value, rest] : null
  }
  return null
}

function readFraction(text: string): Read | null {
  const first = text[0]
  if (first !== undefined && first in UNICODE_FRACTIONS) return [UNICODE_FRACTIONS[first]!, text.slice(1)]
  const read = readSimpleNumber(text)
  if (!read || !text.slice(0, text.length - read[1].length).includes('/')) return null
  return read
}

/** Reads one number, optionally followed by a fraction ("1 1/2" or "1½"). */
function readNumber(text: string): Read | null {
  const whole = readSimpleNumber(text)
  if (!whole) return null
  const [value, afterWhole] = whole
  if (!text.slice(0, text.length - afterWhole.length).includes('/') && Number.isInteger(value)) {
    const fraction = readFraction(afterWhole.replace(/^ +/, ''))
    if (fraction) return [value + fraction[0], fraction[1]]
  }
  return whole
}

/** Reads a quantity ("2", "1/2", "1 1/2", "2-3", "2 to 3") from the start of `text`; a range keeps its lower number. */
function leadingQuantity(text: string): Read | null {
  const first = readNumber(text)
  if (!first) return null
  const trimmed = first[1].trimStart()
  for (const separator of ['to ', '-', '–']) {
    if (trimmed.toLowerCase().startsWith(separator)) {
      const upper = readNumber(trimmed.slice(separator.length).trimStart())
      if (upper) return [first[0], upper[1]]
    }
  }
  return first
}

/** The unit the line's first words name, longest name first, and how many words it took. */
function leadingUnit(tokens: string[]): [unit: string, words: number] | undefined {
  // A capital T is the tablespoon of handwritten cards; a lower-case t could be either spoon.
  if (tokens[0] === 'T') return ['tbsp', 1]
  for (let words = Math.min(LONGEST_UNIT_WORDS, tokens.length); words > 0; words -= 1) {
    const name = tokens.slice(0, words).join(' ').toLowerCase().replace(/\./g, '').replace(/^,+|,+$/g, '')
    const unit = UNIT_ALIASES.get(name)
    if (unit) return [unit, words]
  }
  return undefined
}

/** Parses one line, or returns null when it has no ingredient name. */
export function parseIngredientLine(line: string): ParsedIngredient | null {
  let rest = stripApproximateWords(stripLeadingMarkers(line.trim()))

  let quantity = 1
  const read = numberNamesFood(rest) ? null : leadingQuantity(rest)
  if (read) {
    quantity = read[0]
    // With no amount, "whole" describes the food: "whole peppercorns" aren't ground ones.
    rest = withoutCountingWhole(read[1].trimStart())
  }

  let unit = WHOLE_UNIT
  const tokens = rest.split(/\s+/).filter(Boolean)
  const found = unitNamesFood(rest) ? undefined : leadingUnit(tokens)
  if (found) {
    unit = found[0]
    tokens.splice(0, found[1])
    if (tokens[0]?.toLowerCase() === 'of') tokens.shift()
  }

  const ingredientName = tokens.join(' ').trim()
  if (!ingredientName) return null
  return { quantity, unit, ingredientName }
}

/** Parses a block of text, one ingredient per non-empty line. */
export function parseIngredientText(text: string): ParsedIngredient[] {
  return text.split(/\r\n|\r|\n/).flatMap((line) => {
    const parsed = parseIngredientLine(line)
    return parsed ? [parsed] : []
  })
}
