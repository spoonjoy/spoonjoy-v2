import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { AuthPage } from '~/components/auth/auth-page'

function AuthLayout(props: Omit<ComponentProps<typeof AuthPage>, 'formTitle'> & { formTitle?: string }) {
  return <AuthPage formTitle="Log in" {...props} />
}

describe('AuthLayout', () => {
  it('owns the form heading separately from the editorial title without nesting main', () => {
    render(<AuthLayout formTitle="Connect your kitchen"><p>Form content</p></AuthLayout>)
    expect(screen.getByRole('heading', { level: 1, name: 'Connect your kitchen' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Keep the good recipes close.' })).toBeInTheDocument()
    expect(screen.queryByRole('main')).not.toBeInTheDocument()
  })
  describe('rendering', () => {
    it('renders children', () => {
      render(
        <AuthLayout>
          <h1>Login Form</h1>
        </AuthLayout>
      )
      expect(screen.getByRole('heading', { name: 'Login Form' })).toBeInTheDocument()
    })

    it('renders multiple children', () => {
      render(
        <AuthLayout>
          <h1>Sign up</h1>
          <p>Create your account</p>
          <button>Submit</button>
        </AuthLayout>
      )
      expect(screen.getByRole('heading', { name: 'Sign up' })).toBeInTheDocument()
      expect(screen.getByText('Create your account')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Submit' })).toBeInTheDocument()
    })

    it('renders complex nested children', () => {
      render(
        <AuthLayout>
          <div>
            <form>
              <label htmlFor="email">Email</label>
              <input id="email" type="email" />
              <button type="submit">Login</button>
            </form>
          </div>
        </AuthLayout>
      )
      expect(screen.getByLabelText('Email')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Login' })).toBeInTheDocument()
    })
  })

  describe('marketing copy', () => {
    it('renders the sign-in voice by default', () => {
      render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      expect(screen.getByText('Kitchen sign-in')).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Keep the good recipes close.' })).toBeInTheDocument()
      expect(
        screen.getByText(/Sign in to save, fork, and remember/)
      ).toBeInTheDocument()
    })

    it('renders caller-supplied eyebrow, title, and description', () => {
      render(
        <AuthLayout
          eyebrow="Kitchen connection"
          title="Bring your kitchen with you."
          description="Review what each app can access before you let it into your kitchen."
        >
          <p>Content</p>
        </AuthLayout>
      )
      expect(screen.getByText('Kitchen connection')).toBeInTheDocument()
      expect(screen.getByRole('heading', { name: 'Bring your kitchen with you.' })).toBeInTheDocument()
      expect(screen.getByText(/Review what each app can access/)).toBeInTheDocument()
      expect(screen.queryByText('Kitchen sign-in')).not.toBeInTheDocument()
    })
  })

  describe('legal links', () => {
    it('always renders Privacy and Terms links beneath the form', () => {
      render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy')
      expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute('href', '/terms')
    })
  })

  describe('semantic structure', () => {
    it('does not nest a <main> landmark — root.tsx owns the page <main>', () => {
      render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      expect(screen.queryByRole('main')).not.toBeInTheDocument()
    })

    it('contains children within the layout', () => {
      const { container } = render(
        <AuthLayout>
          <p>Content inside layout</p>
        </AuthLayout>
      )
      const root = container.querySelector('div.sj-page') as HTMLElement | null
      expect(root).not.toBeNull()
      expect(root!).toContainElement(screen.getByText('Content inside layout'))
    })
  })

  describe('layout classes', () => {
    it('applies flex layout classes to the root wrapper', () => {
      const { container } = render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      const root = container.querySelector('div.sj-page')
      expect(root).toHaveClass('min-h-dvh')
      expect(root).toHaveClass('sj-page')
    })

    it('applies editorial split wrapper styles', () => {
      const { container } = render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      const wrapper = container.querySelector('div.sj-page > div')
      expect(wrapper).toHaveClass('grid')
      expect(wrapper).toHaveClass('lg:min-h-dvh')
      expect(wrapper).toHaveClass('lg:grid-cols-[minmax(0,0.92fr)_minmax(24rem,0.58fr)]')
    })

    it('applies printed-cookbook intro section styles', () => {
      const { container } = render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      const intro = container.querySelector('div.sj-page > div > section:first-child')
      expect(intro).toHaveClass('flex')
      expect(intro).toHaveClass('flex-col')
      expect(intro).toHaveClass('justify-between')
      // Margins that don't grow with the text, and a column that never passes the screen's edge (#1488).
      expect(intro).toHaveClass('px-[min(--spacing(5),20px)]')
      expect(intro?.parentElement).toHaveClass('grid-cols-[minmax(0,1fr)]')
    })

    it('keeps the form constrained for focused auth flows', () => {
      const { container } = render(
        <AuthLayout>
          <p>Content</p>
        </AuthLayout>
      )
      const formColumn = container.querySelector('div.sj-page > div > section:nth-child(2) > div')
      expect(formColumn).toHaveClass('w-full')
      expect(formColumn).toHaveClass('max-w-md')
    })
  })
})
