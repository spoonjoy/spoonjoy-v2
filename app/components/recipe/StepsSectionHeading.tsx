import { Button } from '~/components/ouro/button/button'

export interface StepsSectionHeadingProps {
  /** Whether any ingredient or step output is checked off, so there is progress to clear */
  hasProgress: boolean
  /** Whether the steps list ingredients to tap (default: true) */
  showHint?: boolean
  /** Unchecks every ingredient and step output */
  onClearProgress: () => void
}

/**
 * The Steps section's heading, its "Tap ingredients as you go" hint and Clear progress.
 *
 * Clear progress is always laid out at its full size and only becomes visible once something is
 * checked, so the first check moves nothing on the page (it used to appear in the recipe header and
 * push everything below it down). While there is nothing to clear it is invisible, disabled and
 * hidden from assistive technology. It sits with the Steps heading, next to the checklist it clears,
 * as on the native app's recipe page (spoonjoy-apple #143).
 */
export function StepsSectionHeading({ hasProgress, onClearProgress, showHint = true }: StepsSectionHeadingProps) {
  return (
    // A phone has no room for the hint and Clear progress on one line, so there Clear progress
    // trails the Steps heading and the hint takes the line below; on a wider screen the hint keeps
    // the trailing edge and Clear progress sits just before it.
    <div className="mb-6 grid grid-cols-[minmax(0,1fr)_auto] content-start items-end gap-x-6 gap-y-2 border-t border-[var(--sj-border-strong)] pt-6 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
      <div className="col-start-1 row-start-1">
        <p className="sj-eyebrow sj-print-hidden">Cook mode</p>
        <h2 className="mt-3 font-sj-display text-3xl/9 font-semibold text-[var(--sj-ink)] sm:text-4xl/11 print:mt-0">
          Steps
        </h2>
      </div>
      {/* Invisible, not removed, while there is nothing to clear, so its room is always kept. */}
      <div
        aria-hidden={hasProgress ? undefined : true}
        data-state={hasProgress ? 'shown' : 'reserved'}
        className={`col-start-2 row-start-1 -my-1 print:hidden ${hasProgress ? 'visible' : 'invisible'}`}
      >
        <Button
          variant="plain"
          tone="destructive"
          size="sm"
          onClick={onClearProgress}
          disabled={!hasProgress}
          data-testid="clear-progress-button"
        >
          Clear progress
        </Button>
      </div>
      {showHint ? (
        <p className="col-span-2 row-start-2 font-sj-ui text-xs uppercase tracking-[0.18em] text-[var(--sj-ink-soft)] print:hidden sm:col-span-1 sm:col-start-3 sm:row-start-1">
          Tap ingredients as you go
        </p>
      ) : null}
    </div>
  )
}
