# Ouro UI: find the part for a job

Find the job below, then print the pages it names from this folder, three or four at a time so your shell doesn't cut the output:

    cat dialog/confirm-dialog.usage.md button/button.usage.md

Each page has the import, an example, every prop with its type, and when to use another part. It is generated from the source beside it and installed with it, so the two match and you don't need to read both. Only a copy this app has edited can differ.

A page that isn't here is a part this app hasn't added. Add it by its page's name: `npx shadcn@latest add ourostack/ouro-ui/confirm-dialog#v1.3.1510`, or for a page in lib/ouro with `lib-` before the name, `ourostack/ouro-ui/lib-toast#v1.3.1510`. Imports are written with the default alias, `@/components` and `@/lib`; use this app's own from components.json, which also say where the two folders are.

## Actions

- agent-handoff/agent-handoff.usage.md: What a person does once they have seen something built for agents
- button/button.usage.md: A button, or a link styled as one
- button-group/button-group.usage.md: Related buttons joined into one control
- ../../lib/ouro/share.usage.md: Shares a link through the system's share sheet, or copies it where there is none, and says which happened
- ../../lib/ouro/color-scheme-script.usage.md: The script that sets the page's color scheme before it paints, so a reload in dark mode never flashes light
- color-scheme-toggle/color-scheme-toggle.usage.md: The dark mode control: it switches the app between light, dark and the system's scheme, and keeps the choice
- copy-button/copy-button.usage.md: A button that puts a piece of text on the clipboard
- share-button/share-button.usage.md: A button that shares a link
- theme-picker/theme-picker.usage.md: The look chooser: each look's name in its own heading face and ink, on its own paper, ending in one flat square of its primary, so the name is the specimen
- toggle/toggle.usage.md: A button that stays pressed until it is pressed again
- toggle/toggle-group.usage.md: A row of related toggles that share one value
- toolbar/toolbar.usage.md: A row of controls for one surface
- ../../lib/ouro/color-scheme.usage.md: The person's color scheme, the scheme the page shows, and the setter that changes both

## Text

- ../../lib/ouro/claims.usage.md: Marks a sentence of copy as a claim, with the primary source it comes from and a check that it still holds
- text/heading.usage.md: A section title, `<h1>` to `<h6>`, in the theme's foreground color
- kbd/kbd.usage.md: A keyboard shortcut, in the reader's platform's notation
- link/link.usage.md: A text link that navigates through your router
- local-date/local-date.usage.md: A date (and time) in the reader's own time zone and language, in a `<time>` that carries the exact instant
- relative-time/relative-time.usage.md: How long ago (or how soon) something happens, in the reader's language
- text/text.usage.md: Body text in the theme's type scale and colors

## Forms

- autocomplete/autocomplete.usage.md: Suggestions at the text caret
- calendar/calendar.usage.md: A month grid to pick a day or a range of days, with the arrow keys or a press
- checkbox/checkbox.usage.md: A labeled checkbox on the Field contract, with the label to its right
- checkbox/checkbox-group.usage.md: A group of checkboxes under one legend, on the Field contract
- choice-card/choice-card.usage.md: A set of choices shown as cards, each with a picture, a label and a line of description
- color-field/color-field.usage.md: A color on the Field contract
- combobox/combobox.usage.md: A text input that filters a list of items as people type, on the Field contract
- calendar/date-picker.usage.md: A labeled date field
- field/field.usage.md: A labeled form control: the label, an optional description, the control and its error, wired together with ids that match between the server and the browser
- field/fieldset.usage.md: A titled group of related fields
- file-field/file-field.usage.md: A labeled file input with a drop zone, on the Field contract
- form/form.usage.md: A form that validates with the browser's own constraints
- image-cropper/image-cropper.usage.md: A dialog for cropping a photo to a shape before it is used
- image-field/image-field.usage.md: A field for one photo, shown large
- select/native-select.usage.md: A labeled native `<select>` on the Field contract
- number-field/number-field.usage.md: A labeled number input on the Field contract
- otp-field/otp-field.usage.md: A one-time code entry on the Field contract
- radio-group/radio-group.usage.md: A group of radios under one legend, on the Field contract
- ring/ring.usage.md: A ring for choosing one of a few ordered options
- select/select.usage.md: A labeled list of choices on the Field contract
- slider/slider.usage.md: A labeled slider on the Field contract
- switch/switch.usage.md: A labeled on/off switch on the Field contract, with the label to its right
- text-field/text-area.usage.md: A labeled multi-line text field on the Field contract, a native `<textarea>`
- text-field/text-field.usage.md: A labeled one-line text input on the Field contract

## Overlays

- dialog/confirm-dialog.usage.md: Asks the user to confirm an action, with Cancel focused first
- dialog/dialog.usage.md: A dialog that presents itself for the screen
- form/edit-sheet.usage.md: Edits something in a form inside a dialog
- hover-card/hover-card.usage.md: A preview of where a link goes, shown when a mouse rests on the link or the keyboard focuses it
- popover/popover.usage.md: A small panel beside its trigger
- sheet/sheet.usage.md: A panel that slides in from an edge and is dragged back to dismiss
- tooltip/tooltip.usage.md: A short label that appears beside its trigger on hover and keyboard focus

## Menus

- command/command.usage.md: A command palette: a searchable list of every action in the app, in a dialog
- menu/menu.usage.md: A list of actions that opens from a button, from a right-click or long press, or from a menubar, with one API for all three

## Feedback

- agent-change/agent-change.usage.md: The line above a pane's settings that says what the agent changed and who changed it, with Dismiss, and Undo when you pass `onUndo`
- agent-presence/agent-presence.usage.md: The person's always-visible sign of which of their agents are listening to something on their behalf
- ../../lib/ouro/toast.usage.md: Shows a toast: a short message that appears at the bottom of the screen, is read to screen readers once, and dismisses itself
- build-chip/build-chip.usage.md: A compact, neutral chip for the title bar, like Xcode's scheme and activity area
- ../../lib/ouro/feedback.usage.md: Vibrates the device in a short alert pattern, where it can
- celebrate/celebrate.usage.md: A small moment of celebration for something the person finished
- ../../lib/ouro/use-timer.usage.md: A countdown timer that keeps time by the clock, not by ticks, so it stays right in a background tab, across a reload
- ../../lib/ouro/porthole-view.usage.md: Decides what the status spot shows, as a pure function of the service's snapshot, its last heartbeat and this clock, so a window, a CLI and a test reach the same answer
- freshness/freshness.usage.md: How old the data on screen is, and whether the app's cache is fetching it again
- install-prompt/install-prompt.usage.md: A quiet offer to install the web app, shown only where the browser can install it
- level-meter/level-meter.usage.md: A small live input level
- moment/moment.usage.md: A moment in an app's life, shown in the space it is given
- porthole/porthole.usage.md: The status spot: a small round window with one line about how current the app's data is, which opens into the facts behind it
- preview-bar/preview-bar.usage.md: A bar for trying a change before keeping it
- progress/progress.usage.md: A bar that shows how far along a task is, or that it is under way when you can't tell
- route-progress/route-progress.usage.md: The thin bar across the top of the screen while the app loads the next page or submits a form, so a click that waits on the server never feels frozen
- spinner/spinner.usage.md: A small spinning ring that says an action is under way, inline
- sync-status/sync-status.usage.md: One line that says where the person's changes are
- timer/timer.usage.md: A countdown timer with its own controls
- timer/timer-tray.usage.md: The timers that are running, paused or finished, in one strip, so a person who leaves a timer's screen can still see it count down, hear it at zero, and stop it
- toast/toaster.usage.md: Shows the toasts you send with `toast("Saved")` from `@/lib/ouro/toast`
- update-surface/update-surface.usage.md: Shows where an app's update is, and what the person can do about it
- ../../lib/ouro/use-install-prompt.usage.md: Whether the browser offers to install this web app, and the means to offer it at a good moment rather than when the browser chooses
- ../../lib/ouro/use-loading-visible.usage.md: Whether a loading placeholder should show
- ../../lib/ouro/use-optimistic-action.usage.md: Shows a change the moment it is made, undoes it and says why if the server refuses it, and tells the page what is still pending

## Display

- a2ui-surface/a2ui-surface.usage.md: An A2UI renderer for React
- alert/alert.usage.md: An inline message in the page
- app-window/app-window.usage.md: A live piece of interface framed as an application's window
- avatar/avatar.usage.md: A person's picture, or their initials until it loads or when it fails, in a color picked from the name
- badge/badge.usage.md: A short label for a status, category or count
- card/card.usage.md: A surface that groups one thing's content
- carousel/carousel.usage.md: A row of slides the user swipes or steps through with Previous and Next buttons
- code-block/code-block.usage.md: Code or a command on a muted surface in the theme's monospace font, with a caption and a button that copies it
- composed-surface/composed-surface.usage.md: Draws Ouro's composed tree with Ouro HX, whatever format it came in
- cover/cover.usage.md: A thing's cover: its picture, or, without one, the first letter of its title in the theme's heading font on a solid tint of the muted color toward the primary
- description-list/description-list.usage.md: One thing's details as pairs of a term and its value
- empty/empty.usage.md: What a list, search or page shows when it has nothing in it
- fluid-surface/fluid-surface.usage.md: Runs an Ouro Fluid program, a surface's behaviour as data, and draws it with Ouro HX
- lightbox/lightbox.usage.md: Thumbnails that open a full-screen image viewer
- live-captions/live-captions.usage.md: A caption band for a live call or video
- ../../lib/ouro/avatar-pictures.usage.md: Marks pictures the app has already loaded and decoded as ready, so an `Avatar` with the same `src` draws the picture on its first frame instead of its initials
- media-tile/media-tile.usage.md: A tile for one live picture in a call
- mcp-app/ouro-mcp-app.usage.md: An MCP Apps view for React
- ouro-screen/ouro-screen.usage.md: Preview: draws an app's own screen from core's validated screen tree
- separator/separator.usage.md: A thin line in the theme's border color between groups of content, horizontal or vertical
- skeleton/skeleton.usage.md: A placeholder that breathes after a second in the shape and size of content that is still loading, so the content takes its place without moving anything
- unread-dot/unread-dot.usage.md: The dot that marks something unread

## Lists

- accordion/accordion.usage.md: A stack of titles that each open their own content
- checklist/checklist.usage.md: A list of things to tick off
- collapsible/collapsible.usage.md: One section that opens and closes under its title
- item/item.usage.md: One row of a list: leading media, a title with a description, and trailing actions
- item/item-group.usage.md: A list of `Item` rows, with an optional label that names it, lines between the rows, and what to show when it is empty
- reorderable/reorderable.usage.md: A list the user puts in order
- ../../lib/ouro/show-more-fit.usage.md: Records an answer a caller already measured for a height-folded ShowMore with this `measureKey`, `maxHeight` and `minHidden`, so a ShowMore that mounts with that key, or receives it, renders the answer in its first commit and leaves out its own first read
- collapsible/show-more.usage.md: "Show more" for a long list or a long text
- swipe-actions/swipe-actions.usage.md: A list row with actions beside it that a horizontal swipe reveals
- tree-row/tree-row.usage.md: One row of a tree, as in a sidebar of teams and their channels or of folders and their subfolders

## Layout

- aspect-ratio/aspect-ratio.usage.md: A frame that keeps an image, video or map at a fixed shape while its width follows the layout, so the page does not jump when the media loads
- hero/hero.usage.md: The top of a page: a headline with an optional line above it
- ../../lib/ouro/hero-preload-script.usage.md: The inline script that preloads the hero's twin for the page's scheme, from the `<head>`, so the browser fetches that twin once
- page-header/page-header.usage.md: The top of a page: its title with an optional line above it
- page-shell/page-shell.usage.md: The page column of a site
- pane-header/pane-header.usage.md: The one header at the top of a pane
- resizable/resizable.usage.md: Panels side by side (or stacked) with a draggable handle between each pair
- stack/row.usage.md: Lays its children out side by side with an even gap, centered up and down
- scroll-area/scroll-area.usage.md: A scrolling region with a thin scrollbar in the theme's color, inside a height you set
- section-header/section-header.usage.md: The head of a section inside a page
- snap-pip/snap-pip.usage.md: A floating picture inside a container
- stack/stack.usage.md: Lays its children out top to bottom with an even gap
- thread-layout/thread-layout.usage.md: A conversation beside its thread

## Navigation

- auth-layout/auth-layout.usage.md: The page for signing in, signing up or resetting a password
- breadcrumb/breadcrumb.usage.md: The trail from the top of the site to the current page
- family-bar/family-bar.usage.md: The slim strip above a site's own header that links every site of a family, the same links in the same order on each, after a small heading that says what it is
- family-bar/family-footer.usage.md: The foot of a family's site
- navbar/navbar.usage.md: The bar across the top of an app
- navigation-menu/navigation-menu.usage.md: A row of links where some open a panel of further links, each with a line of description
- navigation-rail/navigation-rail.usage.md: The vertical bar of the app's top-level pages on the start edge of a wide screen, as in a chat or mail app or an editor's activity bar
- pagination/pagination.usage.md: Page navigation for a long list
- segmented-control/segmented-control.usage.md: An iOS-style segmented control
- sidebar/sidebar.usage.md: The column of links down the side of an app, in sections, with the current page marked `aria-current="page"` and a bar at the start edge, distinct from hover and press highlights
- sidebar/sidebar-layout.usage.md: The shell of an app with a `Sidebar`
- skip-link/skip-link.usage.md: The "Skip to main content" link a keyboard or screen-reader user meets first on every page, so one Tab and Enter jump past the header and navigation
- sidebar/stacked-layout.usage.md: The shell of an app with a `Navbar`
- tab-bar/tab-bar.usage.md: The bar of tabs at the bottom of a phone screen
- tabs/tabs.usage.md: Tabs that switch between panels in place
- ../../lib/ouro/use-prefetch-intent.usage.md: Calls the app's `prefetch(key)` when a person shows intent to open something

## Data

- chart/chart.usage.md: A chart drawn in the theme's colors, which people can use without seeing it
- table/table.usage.md: A data table: a caption, column headers, and rows, from `columns` and `rows` or from parts
- time-grid/time-grid.usage.md: A day, work week or week of hours, with events placed by their times

## Chat

- message/attachment.usage.md: A file attached to a chat message, or waiting to be sent with one
- attention-card/attention-card.usage.md: Something that waits on the person
- chat-header/chat-header.usage.md: The bar above an open chat
- composer/composer.usage.md: A chat message box: text that grows from one line as the person writes, a send button, and room for the rest of a composer, in one frame with one focus outline
- context-meter/context-meter.usage.md: How much of the model's context window an agent's conversation takes, in the actions row of a `Composer`
- conversation-find/conversation-find.usage.md: The find bar for a conversation
- conversation-list/conversation-list.usage.md: A list of conversations to choose from
- ../../lib/ouro/people-cache.usage.md: A cache of people's names, photos or profiles for an app's avatars and message names, read from your service in batches
- emoji/emoji.usage.md: One emoji from an image catalogue, drawn as an `<img>` the size of the text around it, named by its `alt`
- emoji-picker/emoji-picker.usage.md: An emoji picker for reactions and for putting emoji into text
- markdown/markdown.usage.md: An agent's reply, written in Markdown, drawn with Ouro's own parts
- message/message.usage.md: One message in a chat: who wrote it, their avatar and what they wrote, with any attachments under it
- message/message-list.usage.md: A conversation: `Message`s in a scrolling, labeled region that opens at the newest one
- message/message-list-row.usage.md: The headless building block behind `MessageList`'s "your own message components": one item marked `data-ouro-message-list-item` and carrying the list's own `tabindex`, `aria-posinset`, `aria-setsize` and the rest from its first render
- model-picker/model-picker.usage.md: The model an agent's reply will come from, in the actions row of a `Composer`
- permission-prompt/permission-prompt.usage.md: An agent asking the person's permission before it acts
- plan-approval/plan-approval.usage.md: An agent's plan, waiting for the person before the agent starts on it
- queue-dock/queue-dock.usage.md: The messages a person typed while their agent was busy, waiting above the Composer to go next, in order
- reaction-bar/reaction-bar.usage.md: A message's reactions: each one's emoji and how many chose it, with the person's own pressed and tinted, and quick reactions to add with a single press
- read-receipt/read-receipt.usage.md: Who has seen a message, as small faces under it
- ring-card/ring-card.usage.md: An incoming call, with the caller and the person's choice of audio, video or decline
- subagent-thread/subagent-thread.usage.md: A piece of work your agent handed to a helper agent, as a row in the conversation
- thinking-block/thinking-block.usage.md: An agent's reasoning before its reply
- thread-rail/thread-rail.usage.md: A thread beside its conversation
- message/thread-summary.usage.md: The line under a post that leads to its thread
- todo-list/todo-list.usage.md: An agent's plan, step by step
- tool-call/tool-call.usage.md: One call an agent made to a tool, as a row in its conversation
- tool-call/tool-call-group.usage.md: Several tool calls an agent made in a row, under one line
- typing-indicator/typing-indicator.usage.md: The line under a chat that says who is writing
- ../../lib/ouro/use-person.usage.md: One person from a cache made with `createPeopleCache`

## App setup

- ../../lib/ouro/use-counts.usage.md: Counts, from real use, the moments a person got stuck, so an agent has evidence from people's use
- ../../lib/ouro/early-input.usage.md: Builds an inline script that keeps early input until its original control hydrates
- ../../lib/ouro/fragment-focus-script.usage.md: The inline script that keeps a person's focus where it is on a page whose address names a place on it
- inspector/inspector.usage.md: X-ray for a page built with Ouro HX
- ../../lib/ouro/measure-interaction.usage.md: Runs `fn` in an event handler and names the interaction it belongs to, so the reports `onInteraction` sends carry `name`
- ../../lib/ouro/action-reports.usage.md: Plugs in the one place your app sends its action reports, and returns a function that unplugs it
- ../../lib/ouro/ouro-provider.usage.md: Optional app-level provider that routes internal `href`s through your router's link and groups tooltips
- ../../lib/ouro/live-facts.usage.md: Settles a page's HTML against what is true now, as it is served or built, so nobody has to edit it when that changes
- ../../lib/ouro/use-view-transition.usage.md: Runs a navigation as a same-document view transition
