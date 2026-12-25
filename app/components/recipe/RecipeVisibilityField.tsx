import { RadioGroup, type RadioGroupOption } from '~/components/ouro/radio-group/radio-group'
import { RECIPE_VISIBILITY_CHOICES, type RecipeVisibility } from '~/domains/kitchen'
import { claim } from '~/lib/ouro/claims'

const OPTIONS: Record<RecipeVisibility, RadioGroupOption> = {
  public: { value: 'public', label: 'Public', description: 'Anyone can find it, cook it and save it.' },
  household: { value: 'household', label: 'Household', description: 'Only you and the people in your household.' },
  private: { value: 'private', label: 'Only me', description: claim('Hidden from everyone else, in search and on your profile.', { source: { test: 'test/domains/kitchen/recipe-visibility.test.ts::canRead > lets only its cook read a private recipe' }, verify: [{ testExists: 'test/domains/kitchen/recipe-visibility.test.ts::canRead > lets only its cook read a private recipe' }, { testExists: 'test/lib/search.server.test.ts::search.server > finds a private recipe only for its cook, and keeps its title out of cookbook results' }] }) },
}

export interface RecipeVisibilityFieldProps {
  /** The level shown picked. */
  value: RecipeVisibility
  onChange: (value: RecipeVisibility) => void
  /** Names the field for a form post; the recipe builder reads `value` instead. */
  name?: string
  legend?: string
  disabled?: boolean
}

/** Who can see a recipe, or a cook's default for new ones. */
export function RecipeVisibilityField({
  value,
  onChange,
  name = 'visibility',
  legend = 'Who can see this recipe',
  disabled = false,
}: RecipeVisibilityFieldProps) {
  return (
    <RadioGroup
      legend={legend}
      name={name}
      options={RECIPE_VISIBILITY_CHOICES.map((level) => OPTIONS[level])}
      value={value}
      onValueChange={(next) => onChange(next as RecipeVisibility)}
      disabled={disabled}
    />
  )
}
