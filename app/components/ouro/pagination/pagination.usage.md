# Pagination

Generated from the source beside it and installed with it, so the two match.

Page navigation for a long list: Previous, the page numbers with gaps, and Next, with the current page marked `aria-current="page"`. With `href` every page is a real link, so it works with no JavaScript and through your router; with `onPageChange` the pages are buttons. Below 640px the numbers give way to "Page 3 of 12" between Previous and Next. They give way too when they are wider than the space their container gives them, so the list stays inside a narrow column. Without `pageCount`, for a list that is not counted, it shows Previous and Next only, and `hasNextPage` enables Next.

```tsx
import { Pagination } from "@/components/ouro/pagination/pagination";

<Pagination page={3} pageCount={12} href="/recipes?page={page}" />
<Pagination page={page} pageCount={12} onPageChange={setPage} />
<Pagination page={page} hasNextPage={rows.length > pageSize} href="?page={page}" />
```

- Use `ShowMore` instead when the next rows should join the list in place.

Use `Tabs` to switch between a few named views.

Props (* is required):
- className: string. Layout only: margins, width, grid placement (`mt-6`). Appearance classes warn in development.
- label: string = "Pagination". Names the navigation for screen readers.
- nextLabel: string = "Next". The text of the link to the page after.
- page*: number. The current page, counting from 1.
- pageLabel: string = "Page {page}". What a screen reader calls each page number; `{page}` is the number.
- previousLabel: string = "Previous". The text of the link to the page before.
- ref: Ref<HTMLElement>. Reaches the rendered element.
- siblings: number = 1. How many pages show on each side of the current one before a gap ("1 … 4 5 6 … 12" is `1`). The list keeps the same number of cells on every page, so Next never moves.
- summaryLabel: string = "Page {page} of {pageCount}". The text between Previous and Next where the page numbers do not fit: below 640px, or in a container too narrow for them. `{page}` and `{pageCount}` are the numbers.

And the props of exactly one of these; mixing them is a type error.

With href and hasNextPage:
- hasNextPage: boolean = false. Whether there is a page after this one, which enables Next.
- href*: string | ((page: number) => string). The address of a page: a string with `{page}` (`href="/recipes?page={page}"`, which a Server Component can pass) or a function (`` href={(page) => `/recipes?page=${page}`} ``). Internal paths go through `OuroProvider`'s `linkComponent`, so your router navigates.

With href and pageCount:
- href*: string | ((page: number) => string). The address of a page: a string with `{page}` (`href="/recipes?page={page}"`, which a Server Component can pass) or a function (`` href={(page) => `/recipes?page=${page}`} ``). Internal paths go through `OuroProvider`'s `linkComponent`, so your router navigates.
- pageCount*: number. How many pages there are. From a count of rows: `Math.ceil(total / pageSize)`.

With onPageChange and hasNextPage:
- hasNextPage: boolean = false. Whether there is a page after this one, which enables Next.
- onPageChange*: (page: number) => void. Called with the page number when the person picks a page. Update `page` in it.

With onPageChange and pageCount:
- onPageChange*: (page: number) => void. Called with the page number when the person picks a page. Update `page` in it.
- pageCount*: number. How many pages there are. From a count of rows: `Math.ceil(total / pageSize)`.
