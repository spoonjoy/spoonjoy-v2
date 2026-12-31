import { useEffect } from "react";
import { useFetcher } from "react-router";
import { Button, type ButtonProps } from "~/components/ouro/button/button";
import { useFormElsewhere } from "~/hooks/use-send-elsewhere";
import { clearCookProgressCache } from "~/lib/cook-session-sync";
import { toast } from "~/lib/ouro/toast";

/** Each Log out button outside the Log out page itself, in its form. */
export function LogOutButton(props: Pick<ButtonProps, "variant" | "tone" | "children" | "aria-label">) {
  const fetcher = useFetcher<{ error?: string } | null>();
  const refusal = fetcher.data?.error;
  useEffect(() => {
    if (refusal) toast(refusal, { tone: "destructive" });
  }, [refusal]);
  const logOut = useFormElsewhere(fetcher, "routes/logout", clearCookProgressCache);
  return (
    <fetcher.Form method="post" action="/logout" className="m-0" onSubmit={logOut.onSubmit}>
      <Button type="submit" loading={logOut.loading || fetcher.state !== "idle"} loadingLabel="Logging out" {...props} />
    </fetcher.Form>
  );
}
