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

const WORD = /\p{N}+(?:[./]\p{N}+)*|[\p{L}\p{M}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}]+)*/gu
const NUMBER_WORDS = new Map(Object.entries({
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, half: 0.5,
}))
const isAmountWord = (word: string) => /^\p{N}/u.test(word) || NUMBER_WORDS.has(word)

/** Units a model makes up for food that is only counted, where Spoonjoy writes "whole". */
const COUNTED_AS = /^(?:pieces?|each|items?|units?)$/i
const TYPED_PIECES = /\b(?:pieces?|pcs?|each|ea|items?|units?|chunks?)\b/i

/** Where one ingredient of a line ends and the next, which starts with its amount, begins. */
const NEXT_AMOUNT = /[\r\n]+|(?:[,;]\s+|\s(?:and|plus|&)\s+)(?=\p{N})/u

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
  return leadingQuantity(line)?.[0] ?? NUMBER_WORDS.get(line.split(/\s/)[0]!.toLowerCase())
}

/** The model rounds: "1/3 cup" comes back as 0.33. */
function sameAmount(typed: number | undefined, read: number): boolean {
  return typed !== undefined && Math.abs(typed - read) < 0.01
}

/** Each ingredient `text` lists, with its amount, or none where a sum like "1 cup plus 2 tbsp" gives it. */
function typedParts(text: string) {
  const parts: { typed: string; words: Word[]; amount: number | undefined }[] = []
  let inSum = false
  for (const typed of text.trim().split(NEXT_AMOUNT)) {
    const onlyAmount = parseIngredientLine(typed) === null
    if (!onlyAmount) parts.push({ typed, words: wordsOf(typed), amount: inSum ? undefined : amountOf(typed) ?? 1 })
    inSum = onlyAmount
  }
  return parts
}

/**
 * An AI model's reading of `text`, with each food named in the words the cook typed. The model
 * sometimes takes the "whole" of "whole wheat" for the unit, and answers "apple" one time and
 * "apples" the next, which would list one line as two foods. A name stays as read when it wasn't
 * typed with its amount, or when it was typed in several places that would name it differently.
 */
export function namedAsTyped(ingredients: ParsedIngredient[], text: string): ParsedIngredient[] {
  const parts = typedParts(text)
  return ingredients.map((ingredient) => {
    const read = wordsOf(ingredient.ingredientName)
    const food = read[0]?.word === 'whole' ? read.slice(1) : read
    if (food.length === 0) return ingredient
    const places = parts.flatMap(({ typed, words, amount }) => words
      .map((_, first) => first)
      .filter((first) => first + food.length <= words.length && food.every(({ word }, at) => sameWord(words[first + at]!.word, word)))
      .map((first) => ({ amount, named: inTypedWords(ingredient, food, typed, first, text) })))
    const names = new Set(places.map(({ named }) => `${named.unit} ${named.ingredientName}`.toLowerCase()))
    const place = parts.length === 1 ? places[0] : places.find(({ amount }) => amount === undefined || sameAmount(amount, ingredient.quantity))
    return place && names.size === 1 ? place.named : ingredient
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
  const read = leadingQuantity(rest)
  if (read) {
    quantity = read[0]
    // With no amount, "whole" describes the food: "whole peppercorns" aren't ground ones.
    rest = withoutCountingWhole(read[1].trimStart())
  }

  let unit = WHOLE_UNIT
  const tokens = rest.split(/\s+/).filter(Boolean)
  const found = leadingUnit(tokens)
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
