import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BrowserRouter } from 'react-router'
import { RecipeHeader } from '../../../app/components/recipe/RecipeHeader'

/** The scale lives in the 'Serves' capsule's popover (one-book meta row): open it unless it is open. */
async function openScale() {
  if (!screen.queryByRole('textbox', { name: 'Scale' })) await userEvent.click(await screen.findByTestId('recipe-serves-trigger'));
  await screen.findByRole('textbox', { name: 'Scale' });
}

function renderWithRouter(ui: React.ReactElement) {
  return render(<BrowserRouter>{ui}</BrowserRouter>)
}

const legacyChefPhotoLabel = ['Chef', 'photo'].join(' ')
const legacySpoonjoyCookbookLabel = ['Spoonjoy', 'cookbook'].join(' ')
const legacyCounterLabel = ['On', 'the', 'counter'].join(' ')

describe('RecipeHeader', () => {
  const defaultProps = {
    title: 'Test Recipe',
    chefName: 'Test Chef',
    scaleFactor: 1,
    onScaleChange: vi.fn(),
  }

  it("sets the recipe name in core's sj-type-display role, Fraunces 600 as native's displayTitle, not 800", () => {
    renderWithRouter(<RecipeHeader {...defaultProps} />)

    const title = screen.getByRole('heading', { level: 1, name: 'Test Recipe' })
    expect(title).toHaveClass('sj-type-display', 'max-sm:text-4xl/10', 'lg:text-6xl/14', '2xl:text-7xl/16')
    expect(title.className).not.toMatch(/font-(extrabold|black|bold)\b/)
  })

  describe('chef information', () => {
    it('renders chef name without link when chefId is not provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)

      const chefName = screen.getByText((content, element) => {
        return element?.tagName === 'STRONG' && element?.textContent === 'Test Chef'
      })
      expect(chefName).toBeInTheDocument()
      expect(chefName.closest('a')).toBeNull()
    })

    it('renders chef name as link when chefId is provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} chefId="chef-456" />)

      const chefName = screen.getByText((content, element) => {
        return element?.tagName === 'STRONG' && element?.textContent === 'Test Chef'
      })
      expect(chefName).toBeInTheDocument()
      const link = chefName.closest('a')
      expect(link).toBeInTheDocument()
      expect(link).toHaveAttribute('href', '/users/chef-456')
    })

    it('prefers canonical chef profile href over chefId fallback', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} chefId="chef-456" chefProfileHref="/users/test-chef" />)

      const chefName = screen.getByText((content, element) => {
        return element?.tagName === 'STRONG' && element?.textContent === 'Test Chef'
      })
      expect(chefName.closest('a')).toHaveAttribute('href', '/users/test-chef')
    })

    it('renders chef avatar with initials', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.getByTestId('chef-avatar')).toBeInTheDocument()
    })

    it('renders chef avatar with photo when provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} chefPhotoUrl="https://example.com/photo.jpg" />)
      expect(screen.getByTestId('chef-avatar')).toBeInTheDocument()
    })
  })

  describe('title and description', () => {
    it('renders recipe title', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.getByRole('heading', { name: 'Test Recipe' })).toBeInTheDocument()
    })

    it('renders description when provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} description="A delicious test recipe" />)
      expect(screen.getByText('A delicious test recipe')).toBeInTheDocument()
    })

    it('does not render description section when not provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.queryByText(/delicious/)).toBeNull()
    })

    it('does not render generic cookbook-view or origin labels without real context', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.queryByText('Cookbook view')).toBeNull()
      expect(screen.queryByText('Origin recipe')).toBeNull()
    })

    it('renders masthead and provenance slots when provided', () => {
      renderWithRouter(
        <RecipeHeader
          {...defaultProps}
          masthead={<span>Recipe actions</span>}
          provenance={<span>originally from example.com</span>}
        />
      )
      expect(screen.getByTestId('recipe-masthead')).toHaveTextContent('Recipe actions')
      expect(screen.getByTestId('recipe-header-provenance')).toHaveTextContent('originally from example.com')
    })

    it('sets the action row under the description, as the one-book recipe page reads', () => {
      renderWithRouter(
        <RecipeHeader {...defaultProps} description="Bright and quick." actions={<button type="button">Cook</button>} />
      )
      const cook = screen.getByRole('button', { name: 'Cook' })
      const description = screen.getByText('Bright and quick.')
      expect(description.compareDocumentPosition(cook) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(cook.parentElement).toHaveClass('print:hidden')
    })

    it('closes the masthead with its own rule and no gap on a phone', () => {
      // On a phone the action row draws only its top rule and sits flush on the masthead's
      // bottom rule; a gap there drew two rules a few pixels apart.
      renderWithRouter(<RecipeHeader {...defaultProps} masthead={<span>Recipe actions</span>} />)
      const masthead = screen.getByTestId('recipe-masthead')
      expect(masthead).toHaveClass('border-b', 'sm:pb-4')
      expect(masthead).not.toHaveClass('pb-4')
    })
  })

  describe('recipe image', () => {
    it('runs the cover to the edge of the window beside the title, no wider than a 1024px cover stays sharp', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} coverImageUrl="https://example.com/recipe.jpg" />)

      const layout = screen.getByTestId('recipe-header-layout')
      const image = screen.getByTestId('recipe-image')
      const controls = screen.getByTestId('recipe-header-controls')

      expect(layout).toHaveClass('sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]', 'lg:grid-cols-[32rem_minmax(0,1fr)]')
      expect(layout.className).not.toContain('max-w-[94rem]')
      expect(layout).toHaveClass('lg:min-h-[clamp(22rem,100svh_-_30rem,50rem)]')
      expect(image).toHaveClass('h-[36svh]', 'max-h-[20rem]', 'sm:h-auto', 'sm:min-h-0')
      expect(controls).toHaveClass('mt-8')
      expect(controls.className).not.toContain('mt-auto')
    })

    it('renders recipe image when imageUrl is provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} coverImageUrl="https://example.com/recipe.jpg" />)

      expect(screen.getByTestId('recipe-image')).toBeInTheDocument()
      const img = screen.getByAltText('Photo of Test Recipe')
      expect(img).toHaveAttribute('src', 'https://example.com/recipe.jpg')
    })

    it('renders cover provenance badge when provided', () => {
      renderWithRouter(
        <RecipeHeader
          {...defaultProps}
          coverImageUrl="https://example.com/recipe.jpg"
          coverProvenanceLabel="Editorialized chef photo"
        />
      )

      expect(screen.getByText('Editorial photo')).toBeInTheDocument()
      expect(screen.queryByText('Editorialized chef photo')).toBeNull()
    })

    it('keeps the original active image visible while the editorial cover is processing', () => {
      renderWithRouter(
        <RecipeHeader
          {...defaultProps}
          coverImageUrl="/photos/raw-spoon.jpg"
          coverProvenanceLabel="Original photo"
          activeCoverProcessing={{
            coverId: 'cover-processing',
            activeVariant: 'image',
            targetVariant: 'stylized',
            status: 'processing',
            generationStatus: 'processing',
          }}
        />
      )

      expect(screen.getByAltText('Photo of Test Recipe')).toHaveAttribute('src', '/photos/raw-spoon.jpg')
      expect(screen.getByTestId('cover-provenance-badge')).toHaveTextContent('Original photo')
      expect(screen.getByRole('status')).toHaveTextContent('Styling cover')
    })

    it('labels the cover\'s provenance with an opaque HX Badge over the photo', () => {
      renderWithRouter(
        <RecipeHeader
          {...defaultProps}
          coverImageUrl="https://example.com/bright-recipe.jpg"
          coverProvenanceLabel={legacyChefPhotoLabel}
        />
      )

      const badge = screen.getByTestId('cover-provenance-badge')
      expect(badge).toHaveTextContent('Original photo')
      expect(screen.queryByText(legacyChefPhotoLabel)).toBeNull()
      expect(badge).toHaveAttribute('data-ouro', 'badge')
      expect(badge.className).not.toContain('text-[var(--sj-ink-soft)]')
      expect(badge.className).not.toContain('bg-[color-mix(in_srgb,var(--sj-panel-solid)_92%,transparent)]')
    })

    it('normalizes stale cookbook and counter labels before rendering the cover badge', () => {
      const { rerender } = renderWithRouter(
        <RecipeHeader
          {...defaultProps}
          coverImageUrl="https://example.com/generated-recipe.jpg"
          coverProvenanceLabel={legacySpoonjoyCookbookLabel}
        />
      )

      expect(screen.getByTestId('cover-provenance-badge')).toHaveTextContent('Saved cover')
      expect(screen.queryByText(legacySpoonjoyCookbookLabel)).toBeNull()

      rerender(
        <BrowserRouter>
          <RecipeHeader
            {...defaultProps}
            coverImageUrl="https://example.com/counter-recipe.jpg"
            coverProvenanceLabel={legacyCounterLabel}
          />
        </BrowserRouter>
      )

      expect(screen.getByTestId('cover-provenance-badge')).toHaveTextContent('Saved cover')
      expect(screen.queryByText(legacyCounterLabel)).toBeNull()
    })

    it('renders placeholder when imageUrl is not provided', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.getByTestId('recipe-image-placeholder')).toBeInTheDocument()
      expect(screen.getByRole('img', { name: 'Cover coming soon' })).toBeInTheDocument()
    })

    it("shows Ouro UI's Cover when there is no cover, named for screen readers", () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      const placeholder = screen.getByTestId('recipe-image-placeholder')
      const tile = placeholder.querySelector('[data-ouro="cover"]')
      expect(tile).not.toBeNull()
      expect(tile).toHaveTextContent(defaultProps.title.trim().charAt(0).toUpperCase())
      expect(screen.getByRole('img', { name: 'Cover coming soon' })).toBe(tile)
      // The shape a cover photo has in this slot: square, edge to edge.
      expect(tile).toHaveAttribute('data-shape', 'square')
      expect(Array.from(tile!.classList).filter((token) => /^border(-|$)/.test(token))).toEqual([])
    })

    it('renders explicit awaiting-chef-photo placeholder copy for owners', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} coverPlaceholderLabel="Awaiting first chef photo" />)
      expect(screen.getByTestId('recipe-image-placeholder')).toBeInTheDocument()
      expect(screen.getByRole('img', { name: 'Awaiting first photo' })).toBeInTheDocument()
      expect(screen.queryByRole('img', { name: 'Awaiting first chef photo' })).toBeNull()
    })

    it('renders placeholder when coverImageUrl is empty', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} coverImageUrl="" />)
      expect(screen.getByTestId('recipe-image-placeholder')).toBeInTheDocument()
      expect(screen.queryByTestId('recipe-image')).toBeNull()
    })

    it('renders placeholder when coverImageUrl is null', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} coverImageUrl={null} />)
      expect(screen.getByTestId('recipe-image-placeholder')).toBeInTheDocument()
      expect(screen.queryByTestId('recipe-image')).toBeNull()
    })
  })

  describe('scaling', () => {
    it('leads the meta row with the cook time, then a Serves capsule that says the scaled servings', async () => {
      renderWithRouter(<RecipeHeader {...defaultProps} cookTime="15 min" servings="4" scaleFactor={1.5} />)
      const row = screen.getByTestId('recipe-header-controls')
      expect(row).toHaveTextContent(/^15 min·Serves 6$/)
      expect(screen.getByRole('button', { name: 'Serves 6' })).toHaveAttribute('data-ouro', 'button')
      expect(screen.queryByRole('textbox', { name: 'Scale' })).not.toBeInTheDocument()
    })

    it('names the capsule by the scale when the recipe states no servings, and leaves the time out when no step is timed', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} scaleFactor={2} />)
      expect(screen.getByTestId('recipe-header-controls')).toHaveTextContent(/^Scale 2×$/)
    })

    it('opens the scale, as Ouro HX NumberField at the current scale factor, from the Serves capsule', async () => {
      renderWithRouter(<RecipeHeader {...defaultProps} scaleFactor={2} />)
      await openScale();
      const scale = screen.getByRole('textbox', { name: 'Scale' })
      expect(scale).toHaveValue('2')
      expect(scale).toHaveAttribute('data-ouro-control', 'number-field')
    })

    it('calls onScaleChange a quarter at a time, and never with an empty scale', async () => {
      const onScaleChange = vi.fn()
      renderWithRouter(<RecipeHeader {...defaultProps} onScaleChange={onScaleChange} />)
      await openScale();
      await userEvent.click(screen.getByRole('button', { name: 'Increase scale' }))
      expect(onScaleChange).toHaveBeenLastCalledWith(1.25)
      await userEvent.click(screen.getByRole('button', { name: 'Decrease scale' }))
      expect(onScaleChange).toHaveBeenLastCalledWith(0.75)
      onScaleChange.mockClear()
      await userEvent.clear(screen.getByRole('textbox', { name: 'Scale' }))
      await userEvent.tab()
      expect(onScaleChange).not.toHaveBeenCalled()
    })

    it('describes the scale with the scaled servings when servings text is provided', async () => {
      renderWithRouter(<RecipeHeader {...defaultProps} servings="Serves 4" scaleFactor={2} />)
      await openScale();
      expect(screen.getByRole('textbox', { name: 'Scale' })).toHaveAccessibleDescription('Serves 8')
    })

    it('says what a bare servings number counts under the scale, as the recipe lists do', async () => {
      renderWithRouter(<RecipeHeader {...defaultProps} servings="2" scaleFactor={1.5} />)
      await openScale();
      expect(screen.getByRole('textbox', { name: 'Scale' })).toHaveAccessibleDescription('Serves 3')
    })

    it('keeps the word when a bare servings number scales to a fraction', async () => {
      renderWithRouter(<RecipeHeader {...defaultProps} servings="3" scaleFactor={1.5} />)
      await openScale();
      expect(screen.getByRole('textbox', { name: 'Scale' })).toHaveAccessibleDescription('Serves 4 ½')
    })

    it('does not display original servings note when scale factor is not 1', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} servings="Serves 4" scaleFactor={2} />)
      expect(screen.queryByText(/originally: Serves 4/)).toBeNull()
    })

    it('does not display original servings note when scale factor is 1', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} servings="Serves 4" scaleFactor={1} />)
      expect(screen.queryByText(/originally/)).toBeNull()
    })

    it('leaves Clear progress to the Steps section, so a first check never grows the header', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} progressSyncStatus="synced" />)
      expect(screen.queryByTestId('clear-progress-button')).toBeNull()
    })

    it('keeps syncing and synced for screen readers only, taking no room under the meta row', () => {
      for (const status of ['syncing', 'synced'] as const) {
        const { unmount } = renderWithRouter(<RecipeHeader {...defaultProps} progressSyncStatus={status} />)
        const line = screen.getByTestId('cook-sync-status')
        expect(line).toHaveTextContent(status === 'synced' ? 'Progress synced' : 'Syncing progress…')
        expect(line).toHaveClass('sr-only')
        unmount()
      }
    })

    it('shows a sync problem under the meta row', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} progressSyncStatus="offline" />)
      const line = screen.getByTestId('cook-sync-status')
      expect(line).toHaveTextContent('Progress saved on this device')
      expect(line).not.toHaveClass('sr-only')
      expect(line).toHaveClass('mt-3')
    })

    it('shows no sync status when progress stays on this device', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} progressSyncStatus={null} />)
      expect(screen.queryByTestId('cook-sync-status')).toBeNull()
    })
  })

  describe('no action buttons', () => {
    it('does not render edit, delete, share, or save buttons', () => {
      renderWithRouter(<RecipeHeader {...defaultProps} />)
      expect(screen.queryByRole('link', { name: /edit/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /delete/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /share/i })).toBeNull()
      expect(screen.queryByRole('button', { name: /save/i })).toBeNull()
    })
  })
})

describe('RecipeHeader on paper', () => {
  const props = {
    title: 'Test Recipe',
    chefName: 'Test Chef',
    scaleFactor: 1,
    onScaleChange: vi.fn(),
  }

  it('says what the printed quantities are for, since the scale control does not print', () => {
    const { rerender } = renderWithRouter(<RecipeHeader {...props} servings="4 servings" scaleFactor={2} />)
    const yieldLine = screen.getByTestId('recipe-print-yield')
    expect(yieldLine).toHaveTextContent('Yield: 8 servings · Quantities at 2× the recipe')
    expect(yieldLine).toHaveClass('hidden', 'print:block')

    rerender(<BrowserRouter><RecipeHeader {...props} servings="4 servings" /></BrowserRouter>)
    expect(screen.getByTestId('recipe-print-yield')).toHaveTextContent(/^Yield: 4 servings$/)

    rerender(<BrowserRouter><RecipeHeader {...props} scaleFactor={1.25} /></BrowserRouter>)
    expect(screen.getByTestId('recipe-print-yield')).toHaveTextContent(/^Quantities at 1.25× the recipe$/)

    rerender(<BrowserRouter><RecipeHeader {...props} /></BrowserRouter>)
    expect(screen.queryByTestId('recipe-print-yield')).toBeNull()
  })

  it('leaves the scale control, page actions and empty cover off the printed page', () => {
    renderWithRouter(<RecipeHeader {...props} masthead={<span>Actions</span>} />)
    expect(screen.getByTestId('recipe-header-controls')).toHaveClass('print:hidden')
    expect(screen.getByTestId('recipe-masthead')).toHaveClass('print:hidden')
    expect(screen.getByTestId('recipe-image-placeholder')).toHaveClass('print:hidden')
  })

  it('carries the classes the print stylesheet uses to make the masthead one short column', () => {
    renderWithRouter(<RecipeHeader {...props} coverImageUrl="https://example.com/cover.jpg" />)
    const layout = screen.getByTestId('recipe-header-layout')
    expect(layout).toHaveClass('sj-recipe-header-layout')
    expect(layout.closest('header')).toHaveClass('sj-recipe-header')
    expect(screen.getByTestId('recipe-image')).toHaveClass('sj-recipe-hero')
    expect(screen.getByRole('heading', { level: 1 }).closest('.sj-recipe-header-body')).not.toBeNull()
  })
})
