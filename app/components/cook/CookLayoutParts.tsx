import type { ReactNode } from "react";
import { Button } from "~/components/ouro/button/button";
import { Text } from "~/components/ouro/text/text";
import { useUnitSystem } from "~/components/recipe/use-unit-system";
import type { CookLayout } from "~/components/cook/cook-layout";
import { INGREDIENTS_HIDDEN, RECIPE_PAGE_MAX_NOTES, miseEnPlaceLines } from "~/domains/cooking";

function CookLayoutSection({ title, level, testId, children }: { title: string; level: 2 | 3; testId: string; children: ReactNode }) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} className="sj-cook-text">
      <Heading
        id={`${testId}-heading`}
        className={
          level === 2
            ? "m-0 font-sj-display text-2xl/8 font-semibold text-[var(--sj-ink)]"
            : "m-0 font-sj-ui text-sm font-semibold text-[var(--sj-ink-soft)]"
        }
      >
        {title}
      </Heading>
      {children}
    </section>
  );
}

const LIST = "m-0 mt-3 list-none p-0 font-sj-ui text-base text-[var(--sj-ink)]";

/** Everything to get out, scaled and combined, as the printed page lists it. */
export function MiseEnPlace({ page, scaleFactor, level }: { page: CookLayout["page"]; scaleFactor: number; level: 2 | 3 }) {
  const { system } = useUnitSystem();
  const lines = miseEnPlaceLines(page.steps, { scale: scaleFactor, unitSystem: system });
  return (
    <CookLayoutSection title="Mise en place" level={level} testId="cook-mise-en-place">
      <ul className={level === 2 ? `${LIST} sj-mise-en-place-columns` : LIST}>
        {lines.map((line) => (
          <li key={line} className="break-inside-avoid py-1">{line}</li>
        ))}
      </ul>
    </CookLayoutSection>
  );
}

/** What this cook told themselves to do next time, newest first. */
export function NextTimeNotes({ page, level }: { page: CookLayout["page"]; level: 2 | 3 }) {
  return (
    <CookLayoutSection title="Next time" level={level} testId="cook-next-time">
      <ul className={LIST}>
        {page.nextTimeNotes.slice(0, RECIPE_PAGE_MAX_NOTES).map((note, index) => (
          // Two cooks can leave the same note.
          <li key={index} className="py-1 font-sj-body whitespace-pre-wrap">{note}</li>
        ))}
      </ul>
    </CookLayoutSection>
  );
}

/** Says where the ingredients went when the layout lists them nowhere, and brings them back. */
export function IngredientsHidden({ onShow }: { onShow: () => void }) {
  return (
    <div data-testid="cook-ingredients-hidden" className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <Text tone="muted">{INGREDIENTS_HIDDEN}</Text>
      <Button size="sm" variant="outline" tone="secondary" onClick={onShow}>
        Show ingredients
      </Button>
    </div>
  );
}
