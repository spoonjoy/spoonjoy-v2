# AuthLayout

Generated from the source beside it and installed with it, so the two match.

The page for signing in, signing up or resetting a password: one `Card` in the middle of the screen, with your brand, the title as the page's `<h1>`, the form, and a line under the card. It is the page's `<main>`, at least as tall as the screen, and fills a phone's width.

```tsx
import { AuthLayout } from "@/components/ouro/auth-layout/auth-layout";

<AuthLayout title="Sign in" description="Welcome back." footer={<Link href="/signup">Create an account</Link>}>
  <Form>
    <TextField label="Email" name="email" type="email" required />
    <Button type="submit" fullWidth>Sign in</Button>
  </Form>
</AuthLayout>
```

- Use `SidebarLayout` or `StackedLayout` instead for the signed-in app.

Use `Dialog` for a sign-in prompt over another page.

Props (* is required):
- as: "div" | "main" = "main". The element the layout renders. Pass `"div"` when the layout renders inside a page that already has a `<main>`, since a document has one.
- brand: ReactNode. Your logo or product name, above the title. Link it to the home page.
- children*: ReactNode. The form: fields and the submit button, usually a `Form`.
- className: string. Layout only: margins and height (`min-h-96`). Appearance classes warn in development.
- description: ReactNode. A line under the title: "Welcome back to Spoonjoy."
- footer: ReactNode. A line under the card, such as the link to the other form: "No account? Sign up".
- ref: Ref<HTMLElement>. Reaches the rendered element.
- title*: string. The page's heading, its `<h1>`: "Sign in".

It also takes the element's own attributes and handlers, such as `id`, `aria-*` and `onClick`.
