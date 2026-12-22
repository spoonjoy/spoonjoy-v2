import { defineFlag } from "../define-flag";

declare module "../define-flag" {
  interface DeclaredFlags {
    cook_print: true;
  }
}

export default defineFlag("cook_print", "The recipe page's Print and layout sheet, its saved view and mise en place: cook from one page and print it your way.");
