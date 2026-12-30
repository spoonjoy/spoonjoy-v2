export type IngredientInputMode = 'ai' | 'manual'

export const DEFAULT_STORAGE_KEY = 'ingredient-input-mode'

/**
 * Reads mode from localStorage, returning null on error or invalid value
 */
export function readStoredMode(key = DEFAULT_STORAGE_KEY): IngredientInputMode | null {
  try {
    const stored = localStorage.getItem(key)
    if (stored === 'ai' || stored === 'manual') {
      return stored
    }
    return null
  } catch {
    return null
  }
}

/**
 * Writes mode to localStorage, silently failing on error
 */
export function writeStoredMode(mode: IngredientInputMode, key = DEFAULT_STORAGE_KEY): void {
  try {
    localStorage.setItem(key, mode)
  } catch {
    // Silently ignore localStorage errors
  }
}
