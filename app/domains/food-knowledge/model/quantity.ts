import Fraction from 'fraction.js'

/**
 * Unicode fraction characters for common cooking fractions
 */
const UNICODE_FRACTIONS: Record<string, string> = {
  '1/2': '½',
  '1/3': '⅓',
  '2/3': '⅔',
  '1/4': '¼',
  '3/4': '¾',
  '1/5': '⅕',
  '2/5': '⅖',
  '3/5': '⅗',
  '4/5': '⅘',
  '1/6': '⅙',
  '5/6': '⅚',
  '1/8': '⅛',
  '3/8': '⅜',
  '5/8': '⅝',
  '7/8': '⅞',
}

/**
 * Converts a fraction string (e.g., "1/2") to its Unicode character if available
 */
function toUnicodeFraction(fractionStr: string): string {
  return UNICODE_FRACTIONS[fractionStr] || fractionStr
}

/**
 * Rounds a number to the nearest common cooking fraction (1/8 precision for most values)
 */
function roundToNearestFraction(n: number): Fraction {
  // First, check if we're already very close to a clean eighth
  // This takes priority over thirds/sixths matching
  const eighthsRounded = Math.round(n * 8) / 8
  if (Math.abs(n - eighthsRounded) < 0.02) {
    return new Fraction(eighthsRounded)
  }

  // Handle special cases for thirds (1/3, 2/3) which don't divide evenly by 1/8
  const thirds = [1 / 3, 2 / 3, 4 / 3, 5 / 3, 7 / 3, 8 / 3]
  for (const third of thirds) {
    if (Math.abs(n - third) < 0.05) {
      return new Fraction(third)
    }
  }

  // Handle sixths (1/6, 5/6)
  const sixths = [1 / 6, 5 / 6, 7 / 6, 11 / 6]
  for (const sixth of sixths) {
    if (Math.abs(n - sixth) < 0.03) {
      return new Fraction(sixth)
    }
  }

  // Round to nearest 1/8 for other values
  return new Fraction(eighthsRounded)
}

/**
 * Formats a number as a pretty fraction string using Unicode characters
 *
 * @param quantity - The number to format
 * @returns A formatted string with Unicode fractions (e.g., "1 ½", "¼", "3")
 *
 * @example
 * formatQuantity(1.5) // "1 ½"
 * formatQuantity(0.25) // "¼"
 * formatQuantity(2) // "2"
 */
export function formatQuantity(quantity: number): string {
  // Handle null, undefined, and NaN
  if (quantity == null || Number.isNaN(quantity)) {
    return ''
  }

  // Handle negative numbers
  const isNegative = quantity < 0
  const absQuantity = Math.abs(quantity)

  // Round to nearest common fraction
  const fraction = roundToNearestFraction(absQuantity)

  // Get the fraction string (e.g., "1 1/2" or "1/4")
  const fractionStr = fraction.toFraction(true) // true = mixed fractions

  if (fractionStr === '0') {
    return '0'
  }

  // Parse and convert to Unicode fractions
  const parts = fractionStr.split(' ')
  let result: string

  if (parts.length === 2) {
    // Mixed fraction: "1 1/2" -> "1 ½"
    const whole = parts[0]
    const frac = toUnicodeFraction(parts[1])
    result = `${whole} ${frac}`
  } else if (parts[0].includes('/')) {
    // Simple fraction: "1/2" -> "½"
    result = toUnicodeFraction(parts[0])
  } else {
    // Whole number: "2" -> "2"
    result = parts[0]
  }

  if (isNegative && result !== '0') {
    result = `-${result}`
  }

  return result
}

/**
 * Scales a quantity by a factor
 *
 * @param quantity - The original quantity
 * @param scaleFactor - The factor to multiply by
 * @returns The scaled quantity
 *
 * @example
 * scaleQuantity(2, 1.5) // 3
 * scaleQuantity(0.5, 2) // 1
 */
export function scaleQuantity(quantity: number, scaleFactor: number): number {
  if (quantity == null || scaleFactor == null) {
    return 0
  }

  return quantity * scaleFactor
}

/**
 * Scales all numbers in a servings text string
 *
 * @param text - The servings text (e.g., "Serves 4", "Makes 12 cookies")
 * @param scaleFactor - The factor to multiply by
 * @returns The text with all numbers scaled
 *
 * @example
 * scaleServingsText("Serves 4", 2) // "Serves 8"
 * scaleServingsText("Feeds 2-4 people", 2) // "Feeds 4-8 people"
 */
export function scaleServingsText(text: string, scaleFactor: number): string {
  if (text == null) {
    return ''
  }

  if (text === '') {
    return ''
  }

  // Match integers and decimals
  const numberRegex = /(\d+\.?\d*)/g

  return text.replace(numberRegex, (match) => {
    const num = parseFloat(match)
    const scaled = num * scaleFactor

    // If the result is a whole number, return it as such
    if (Number.isInteger(scaled)) {
      return String(scaled)
    }

    // Otherwise, format as a pretty fraction
    return formatQuantity(scaled)
  })
}

/**
 * Formats a stored recipe servings value for static labels.
 *
 * The schema stores freeform text, so avoid producing awkward doubles like
 * "Serves 4 servings" when the author already wrote a full phrase.
 */
export function formatServingsLabel(text: string | null | undefined): string {
  if (text == null) {
    return ''
  }

  const trimmed = text.trim()
  if (trimmed === '') {
    return ''
  }

  if (/^(serves?|servings?|makes?|yields?|feeds?|for)\b/i.test(trimmed)) {
    return trimmed
  }

  if (/^\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?$/.test(trimmed)) {
    return `Serves ${trimmed}`
  }

  return trimmed
}

// Unit words a cook reads in the plural past one ("2 cups", "3 cloves"). Abbreviations such as
// "tsp", "g" or "oz" and units already written in the plural are shown as written.
const PLURAL_UNITS: Record<string, string> = {
  bag: 'bags',
  bottle: 'bottles',
  box: 'boxes',
  bunch: 'bunches',
  can: 'cans',
  clove: 'cloves',
  cup: 'cups',
  dash: 'dashes',
  drop: 'drops',
  ear: 'ears',
  fillet: 'fillets',
  gram: 'grams',
  handful: 'handfuls',
  head: 'heads',
  inch: 'inches',
  jar: 'jars',
  kilogram: 'kilograms',
  leaf: 'leaves',
  liter: 'liters',
  litre: 'litres',
  ounce: 'ounces',
  package: 'packages',
  piece: 'pieces',
  pinch: 'pinches',
  pint: 'pints',
  pound: 'pounds',
  quart: 'quarts',
  sheet: 'sheets',
  slice: 'slices',
  sprig: 'sprigs',
  stalk: 'stalks',
  stick: 'sticks',
  strip: 'strips',
  tablespoon: 'tablespoons',
  teaspoon: 'teaspoons',
}

// Units counted in whole things. A shopper buys 2 lemons, not 1 ¼, so the shopping list rounds
// these up.
const COUNT_UNITS = new Set([
  'bag', 'bottle', 'box', 'bunch', 'can', 'clove', 'ear', 'fillet', 'head', 'jar', 'package',
  'piece', 'slice', 'sprig', 'stalk', 'stick', 'whole',
])

function singularUnit(unit: string): string {
  const lower = unit.toLowerCase()
  const singular = Object.keys(PLURAL_UNITS).find((key) => PLURAL_UNITS[key] === lower)
  return singular ?? lower
}

/**
 * Whether a unit counts whole things (whole, clove, can...), in either number.
 */
export function isCountUnit(unit: string | null | undefined): boolean {
  return unit != null && COUNT_UNITS.has(singularUnit(unit.trim()))
}

export interface FormatAmountOptions {
  /** Round counted units up to the next whole number (for the shopping list). */
  roundCountsUp?: boolean
}

// Where an amount goes, words for one the cook judges rather than measures. A recipe parser stores
// "salt, to taste" as 1 "to taste" of salt, so the number is a placeholder a cook should never read.
const JUDGED_AMOUNTS = new Set([
  'to taste', 'as needed', 'as desired', 'as required', 'if needed', 'if desired', 'optional',
  'for garnish', 'to garnish', 'for serving', 'to serve', 'for dusting', 'for frying', 'for greasing', 'to finish',
])

// A name may carry the amount itself ("salt, to taste") when nothing measured goes with it.
const JUDGED_IN_NAME = /(?:^|[\s,(])(to taste|as needed|as desired|as required|if needed|if desired)[\s.)]*$/i

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

function isJudgedUnit(unit: string | null | undefined): boolean {
  return unit != null && JUDGED_AMOUNTS.has(words(unit))
}

/**
 * What a cook reads for an amount they judge rather than measure, never a number, at any scale:
 * "to taste" for salt stored as 1 "to taste", "" when the name already says it ("salt, to taste"
 * with no unit), and null for a measured amount.
 *
 * @example
 * judgedAmount({ unit: 'to taste', name: 'salt' }) // "to taste"
 * judgedAmount({ unit: '', name: 'salt, to taste' }) // ""
 * judgedAmount({ unit: 'tsp', name: 'salt' }) // null
 */
export function judgedAmount({ unit, name }: { unit?: string | null; name?: string | null }): string | null {
  if (isJudgedUnit(unit)) return unit!.trim()
  const unmeasured = !unit?.trim() || unit.trim().toLowerCase() === 'whole'
  return unmeasured && JUDGED_IN_NAME.test(name ?? '') ? '' : null
}

/**
 * An ingredient as one line of a list: "2 cups flour", "flour" with no amount, and an amount the
 * cook judges after the name, once: "salt, to taste".
 */
export function ingredientLine(amount: string, ingredient: { unit?: string | null; name: string }): string {
  const judged = judgedAmount(ingredient)
  if (judged !== null) return judged ? `${ingredient.name}, ${judged}` : ingredient.name
  return amount ? `${amount} ${ingredient.name}` : ingredient.name
}

/**
 * The unit to show beside a food's name where units are shown as stored: none for a "whole" the
 * name already says, so 5 "whole" of "whole cloves" reads "5 whole cloves".
 */
export function unitBesideName(unit: string | null | undefined, name: string): string {
  const shown = unit?.trim() ?? ''
  return shown.toLowerCase() === 'whole' && /^whole\b/i.test(name.trim()) ? '' : shown
}

/**
 * The one way Spoonjoy writes an amount: a rounded, Unicode-fraction quantity followed by its
 * unit, with the unit in the plural past one.
 *
 * @example
 * formatAmount(0.3125, 'cup') // "⅓ cup"
 * formatAmount(2.5, 'cup') // "2 ½ cups"
 * formatAmount(1.25, 'whole', { roundCountsUp: true }) // "2"
 * formatAmount(null, 'pinch') // "pinch"
 */
export function formatAmount(
  quantity: number | string | null | undefined,
  unit: string | null | undefined,
  { roundCountsUp = false }: FormatAmountOptions = {},
): string {
  const numeric = typeof quantity === 'string' ? Number.parseFloat(quantity) : quantity
  const hasQuantity = numeric != null && Number.isFinite(numeric)
  const trimmedUnit = unit?.trim() ?? ''
  if (isJudgedUnit(trimmedUnit)) {
    return trimmedUnit
  }
  const value = hasQuantity && roundCountsUp && isCountUnit(trimmedUnit) && numeric > 0
    ? Math.ceil(numeric - 1e-9)
    : numeric
  const quantityText = hasQuantity ? formatQuantity(value as number) : ''

  // "whole" is how a counted ingredient is stored, not a word a cook writes: "2 lemons" reads as
  // "2", not "2 whole" (product review 2026-10-09).
  if (trimmedUnit.toLowerCase() === 'whole') {
    return quantityText
  }

  let unitText = trimmedUnit
  const plural = PLURAL_UNITS[trimmedUnit.toLowerCase()]
  if (plural && hasQuantity && (value as number) > 1 && quantityText !== '1') {
    unitText = trimmedUnit === trimmedUnit.toLowerCase() ? plural : plural.charAt(0).toUpperCase() + plural.slice(1)
  }

  return [quantityText, unitText].filter(Boolean).join(' ')
}
