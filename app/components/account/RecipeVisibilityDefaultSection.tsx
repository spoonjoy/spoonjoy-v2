import { useState } from 'react'
import { useFetcher } from 'react-router'
import { Card } from '~/components/ouro/card/card'
import { Button } from '~/components/ouro/button/button'
import { Text } from '~/components/ouro/text/text'
import { tellWhenAnswered, type ModerationAnswer } from '~/domains/community-and-federation'
import { useStillHere } from '~/hooks/use-still-here'
import { RecipeVisibilityField } from '~/components/recipe/RecipeVisibilityField'
import type { RecipeVisibility } from '~/domains/kitchen'
import { useLatestAnswer } from '~/lib/one-time-value'
import { claim } from '~/lib/ouro/claims'
import { toast } from '~/lib/ouro/toast'

const UNSAVED_TOAST = 'recipe-visibility-unsaved'
let sends = 0

export interface RecipeVisibilityDefaultSectionProps {
  /** The cook's default for new recipes. */
  value: RecipeVisibility
}

/** Account settings: who can see the cook's new recipes, unless they choose otherwise on the recipe. */
export function RecipeVisibilityDefaultSection({ value }: RecipeVisibilityDefaultSectionProps) {
  const fetcher = useFetcher<ModerationAnswer>()
  const [visibility, setVisibility] = useState<RecipeVisibility>(value)
  const here = useStillHere()
  const saving = fetcher.state !== 'idle'
  const latest = useLatestAnswer(fetcher.data)
  const saved = !saving && latest?.success === true

  // A message says every refusal, as it comes: they can leave before the answer, or while the page reloads after it.
  const onSend = (form: HTMLFormElement) => {
    const send = ++sends
    toast.dismiss(UNSAVED_TOAST)
    tellWhenAnswered(form, (outcome, signedOut) => {
      // A later save has replaced this choice, and tells its own outcome.
      if (outcome?.success === true || send !== sends) return
      // With no answer to read, the page they are on becomes the error page. Signed out, it becomes the login page.
      if (here.current && !outcome && !signedOut) return
      let why = outcome ? outcome.message : "Spoonjoy's answer was an error. Choose it again in Settings."
      if (signedOut) why = 'You were signed out. Sign in, then choose it again in Settings.'
      toast(outcome || signedOut ? "Who can see your new recipes wasn't saved." : 'Who can see your new recipes may not be saved.', {
        id: UNSAVED_TOAST,
        tone: 'destructive',
        description: why,
        duration: Infinity,
      })
    })
  }

  return (
    <Card as="section" headingLevel={2} stackBelow="sm" className="my-4" data-testid="recipe-visibility-section" title="New recipes">
      <fetcher.Form method="post" onSubmit={(event) => onSend(event.currentTarget)} className="space-y-4">
        <input type="hidden" name="sendId" />
        <input type="hidden" name="intent" value="setRecipeVisibilityDefault" />
        <RecipeVisibilityField
          legend="Who can see your new recipes"
          value={visibility}
          onChange={setVisibility}
          disabled={saving}
        />
        <Text tone="muted">{claim("You can still change it on each recipe.", { source: { file: "app/components/recipe/RecipeBuilder.tsx" }, verify: [{ fileLine: "app/components/recipe/RecipeBuilder.tsx", pattern: "<RecipeVisibilityField value=\\{visibility\\} onChange=\\{setVisibility\\}" }] })}</Text>
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={saving}>{saving ? 'Saving...' : 'Save'}</Button>
          {saved ? <Text role="status">Saved.</Text> : null}
        </div>
      </fetcher.Form>
    </Card>
  )
}
