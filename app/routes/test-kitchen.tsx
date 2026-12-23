import type { Route } from "./+types/test-kitchen";
import { useState } from "react";
import { RecipeCookView, useCookModeReturnFocus } from "~/components/cook/RecipeCookView";
import { CookTimerTray } from "~/components/recipe/CookTimers";
import { SCALE_RANGE } from "~/components/cook/cook-controller";
import { CookbookPage } from "~/components/cookbook/page";
import { PageHeader } from "~/components/ouro/page-header/page-header";
import { AspectRatio } from "~/components/ouro/aspect-ratio/aspect-ratio";
import { Button } from "~/components/ouro/button/button";
import { NumberField } from "~/components/ouro/number-field/number-field";
import { Switch } from "~/components/ouro/switch/switch";
import { Heading } from "~/components/ouro/text/heading";
import { Text } from "~/components/ouro/text/text";
import { DayNightImage } from "~/components/media/DayNightImage";
import { claim } from "~/lib/ouro/claims";
import { useLocalCookController } from "~/lib/cook/local-cook-controller";
import { useXray } from "~/components/xray/xray-provider";
import { scaleServingsText } from "~/domains/food-knowledge";
import { TEST_KITCHEN } from "~/lib/test-kitchen/content";
import { resetTestKitchen, testKitchenProgressStorage } from "~/lib/test-kitchen/storage";
import { resetTimer } from "~/lib/ouro/use-timer";
import type { CookTimer } from "~/lib/cook-timers";
import { Alert } from "~/components/ouro/alert/alert";

export function meta({}: Route.MetaArgs) {
  return [
    { title: "Test Kitchen | Spoonjoy" },
    {
      name: "description",
      content: "Cook a Spoonjoy recipe without an account: tick off ingredients, scale it, run its timer, and turn on X-ray to see the Ouro HX components it is built from.",
    },
  ];
}

const INTRO = claim("A real Spoonjoy recipe page, open to everyone. Nothing here needs an account, and your progress stays in this browser.", {
  source: { test: "test/routes/test-kitchen.test.tsx::Test Kitchen > opens to anyone: the recipe, what to try, and a way to sign up, with no request of its own" },
  verify: [
    { testExists: "test/routes/test-kitchen.test.tsx::Test Kitchen > opens to anyone: the recipe, what to try, and a way to sign up, with no request of its own" },
    { testExists: "test/routes/test-kitchen.test.tsx::Test Kitchen > keeps a visitor's ticks in this browser" },
  ],
});

const WHAT_TO_TRY = [
  "Tick off the first step's ingredients. Your progress stays in this browser.",
  "Change the scale and watch every amount follow.",
  "Start cooking, then run the twelve-minute timer on step one.",
  "Turn on X-ray to see every Ouro HX component on the page, with its docs and its source.",
];

/** The Test Kitchen. Its X-ray switch drives the site's one X-ray (root.tsx's XrayProvider), which the footer opens too. */
export default function TestKitchen() {
  const { open: xray, setOpen: setXray } = useXray();
  // Resetting starts the kitchen over: a new controller, reading the storage it just emptied.
  const [visit, setVisit] = useState(0);
  const [resetWarning, setResetWarning] = useState(false);

  return (
    <>
      <TestKitchenRecipe
        key={visit}
        xray={xray}
        onXrayChange={setXray}
        onReset={(timers) => {
          const results = timers.map((timer) => resetTimer(timer.timerId));
          setResetWarning(results.includes(false));
          resetTestKitchen();
          setVisit((current) => current + 1);
        }}
      />
      {resetWarning ? <Alert tone="destructive" title="Spoonjoy didn't save some timer resets, so those timers may come back after a reload." /> : null}
    </>
  );
}

function TestKitchenRecipe({ xray, onXrayChange, onReset }: {
  xray: boolean;
  onXrayChange: (open: boolean) => void;
  onReset: (timers: readonly CookTimer[]) => void;
}) {
  const controller = useLocalCookController(TEST_KITCHEN.recipe, testKitchenProgressStorage);
  const { recipe, cover } = TEST_KITCHEN;
  const startRef = useCookModeReturnFocus<HTMLButtonElement>(controller.cookMode);

  // Cook mode is the whole page, as on a recipe of your own.
  if (controller.cookMode) {
    return <RecipeCookView controller={controller} />;
  }

  return (
    <CookbookPage>
      <PageHeader
        eyebrow="Try Spoonjoy"
        title="Spoonjoy Test Kitchen"
        description={INTRO}
        actions={<Button href="/signup">Make it yours: sign up</Button>}
        size="lg"
        divider
      />

      <section aria-labelledby="test-kitchen-try" className="mt-8 grid gap-4 md:grid-cols-2 md:items-start">
        <div>
          <Heading level={2} size="lg" id="test-kitchen-try">What to try</Heading>
          <ul className="mt-3 grid list-disc gap-2 ps-6 text-base/7 text-[var(--sj-ink)]">
            {WHAT_TO_TRY.map((idea) => <li key={idea}>{idea}</li>)}
          </ul>
        </div>
        <div className="grid gap-4 md:justify-items-end">
          <Switch
            label="X-ray"
            description="Outlines the Ouro HX components on this page, with links to their docs and source."
            checked={xray}
            onCheckedChange={onXrayChange}
          />
          <Button variant="outline" tone="secondary" onClick={() => onReset(controller.timers)}>Reset the kitchen</Button>
        </div>
      </section>

      <section aria-labelledby="test-kitchen-recipe" className="mt-10 grid gap-8 lg:grid-cols-[minmax(0,37.5rem)_minmax(24rem,1fr)] lg:items-center">
        <AspectRatio ratio={cover.width / cover.height} className="max-w-[37.5rem]">
          <DayNightImage day={{ src: cover.src }} night={{ src: cover.nightSrc }} alt={cover.alt} width={cover.width} height={cover.height} />
        </AspectRatio>
        <div className="grid gap-5">
          <Heading level={2} size="display" id="test-kitchen-recipe">{recipe.title}</Heading>
          <Text size="lg" tone="muted">{TEST_KITCHEN.description}</Text>
          <NumberField
            label="Scale"
            description={scaleServingsText(TEST_KITCHEN.servings, controller.scaleFactor)}
            value={controller.scaleFactor}
            {...SCALE_RANGE}
            format={{ maximumFractionDigits: 2 }}
            decrementLabel="Decrease scale"
            incrementLabel="Increase scale"
            onValueChange={(next) => {
              if (next !== null) controller.setScale(next);
            }}
          />
          <Button ref={startRef} onClick={controller.enterCookMode}>Start cooking</Button>
        </div>
      </section>

      <CookTimerTray timers={controller.timers} />
      <RecipeCookView controller={controller} />
    </CookbookPage>
  );
}
