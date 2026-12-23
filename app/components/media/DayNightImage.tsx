import clsx from "clsx";
import type { ImgHTMLAttributes } from "react";
import { LAZY_IMAGE_PROPS } from "~/lib/image-loading";

type ImageAddresses = Pick<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet">;

/**
 * One of Spoonjoy's own pictures, with the same scene by evening light for the dark theme. CSS shows one of them, as
 * Ouro UI's Hero does, and a browser doesn't fetch a lazy picture that is hidden.
 */
export function DayNightImage({ day, night, className, ...props }: { day: ImageAddresses; night: ImageAddresses } & Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet">) {
  return (
    <>
      <img {...props} {...day} className={clsx(className, "dark:hidden")} />
      <img {...props} {...LAZY_IMAGE_PROPS} {...night} className={clsx(className, "hidden dark:block")} />
    </>
  );
}
