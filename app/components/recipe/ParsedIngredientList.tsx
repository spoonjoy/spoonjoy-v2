import { Plus } from 'lucide-react'
import { Button } from '~/components/ouro/button/button'
import { ParsedIngredientRow } from './ParsedIngredientRow'
import type { ParsedIngredient } from '~/lib/ingredient-parse.server'

export interface ParsedIngredientListProps {
  ingredients: ParsedIngredient[]
  onEdit: (index: number, ingredient: ParsedIngredient) => void
  onRemove: (index: number) => void
  /**
   * Adds the listed ingredients somewhere else (the step). Leave it out when the
   * list already is the step's ingredients; the "Add All" button is then hidden
   * rather than shown as a button that does nothing.
   */
  onAddAll?: (ingredients: ParsedIngredient[]) => void
  disabled?: boolean
  loading?: boolean
}

export function ParsedIngredientList({
  ingredients,
  onEdit,
  onRemove,
  onAddAll,
  disabled = false,
  loading = false,
}: ParsedIngredientListProps) {
  const isDisabled = disabled || loading

  const handleRowEdit = (index: number) => (updatedIngredient: ParsedIngredient) => {
    onEdit(index, updatedIngredient)
  }

  const handleRowRemove = (index: number) => () => {
    onRemove(index)
  }

  if (ingredients.length === 0) {
    return (
      <div className="py-4" aria-live="polite">
        <p className="text-center text-[var(--sj-ink-soft)]">No ingredients parsed yet</p>
      </div>
    )
  }

  return (
    <div>
      <h3 className="text-lg font-semibold mb-3">
        Ingredients ({ingredients.length})
      </h3>
      <ul className="m-0 list-none divide-y divide-[var(--sj-border)] p-0" role="list">
        {ingredients.map((ingredient, index) => (
          <ParsedIngredientRow
            key={index}
            ingredient={ingredient}
            onEdit={handleRowEdit(index)}
            onRemove={handleRowRemove(index)}
            disabled={isDisabled}
          />
        ))}
      </ul>
      {onAddAll && (
        <div className="mt-4">
          <Button
            type="button"
            onClick={() => onAddAll(ingredients)}
            disabled={isDisabled}
            aria-busy={loading}
            aria-label={`Add all ${ingredients.length} ${ingredients.length === 1 ? 'ingredient' : 'ingredients'} to recipe`}
          >
            <Plus data-slot="icon" aria-hidden="true" />
            Add all ({ingredients.length})
          </Button>
        </div>
      )}
    </div>
  )
}
