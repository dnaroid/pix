# Pix Desktop Design Contract

This document defines the visual language for the desktop application. It is a decision contract, not an inspiration board.

Theme: **Pix Desktop semantic theme**
Light foundation: **Claude+** —
`https://tweakcn.com/themes/cmdght103000n04lh3e2ae93r`
Dark direction: **high-contrast, cool desktop palette inspired by Zed**

The live light and dark token values are defined in `desktop/src/styles.css`;
the tweakcn link records the light-theme origin only.

## 1. Product character

The application is a compact desktop productivity tool.

Do not design pages. Design a window, panes, commands, and transient surfaces.

Its visual model is a strict modern **chat/IDE workbench**: conversation,
technical output, navigation, editor-like input, and runtime chrome should feel
like one integrated desktop environment rather than separate chat and dashboard
products.

The interface SHOULD feel:

- calm rather than sterile;
- quiet rather than decorative;
- professional rather than corporate-heavy;
- dense enough for daily desktop work;
- precise and editor-like in its pane geometry and interaction states;
- tactile through subtle surfaces, borders, and restrained radius;
- consistent with the active semantic palette: warm neutral/terracotta in light
  mode and cool, crisp, high-contrast surfaces in dark mode.

The interface MUST NOT drift toward a generic AI/SaaS landing-page aesthetic.

Avoid oversized hero typography, gradient decoration, glassmorphism, neon glows, giant empty cards, excessive pills, and decorative background effects.

## 2. Source of truth

For visual implementation, use this priority:

1. Explicit task requirements.
2. Live semantic theme tokens in `desktop/src/styles.css`.
3. This `wiki/desktop/design.md`.
4. Existing neighboring UI patterns that do not conflict with the above.
5. Generic frontend conventions.

Do not copy a legacy local style when it contradicts the current semantic theme.

## 3. Styling model

New UI SHOULD use Tailwind CSS v4 with semantic utilities backed by the theme variables.

Prefer:

```text
bg-background
text-foreground
bg-card
text-card-foreground
bg-popover
text-popover-foreground
bg-primary
text-primary-foreground
bg-secondary
text-secondary-foreground
bg-muted
text-muted-foreground
bg-accent
text-accent-foreground
border-border
border-input
ring-ring
bg-sidebar
text-sidebar-foreground
bg-chrome
text-chrome-foreground
bg-chrome-hover
bg-panel
bg-panel-strong
bg-panel-hover
bg-panel-selected
bg-chat-user
border-chat-user-border
bg-code
border-code-border
bg-selection
text-selection-foreground
text-tool-success
text-tool-warning
text-tool-error
```

Use the configured semantic radius and shadow utilities.

Do not introduce arbitrary visual values such as:

```text
bg-[#...]
text-[#...]
border-[#...]
rounded-[...]
shadow-[...]
```

Arbitrary dimensions are acceptable only when they express a real desktop constraint that is not part of the theme, such as a minimum pane width or a known titlebar height.

## 4. Color behavior

### Primary accent

Primary is emphasis, not decoration. Its hue is theme-dependent: light mode uses
the Claude+ terracotta accent, while dark mode uses a cool blue accent for
clearer desktop contrast.

Use primary for:

- the dominant action in a local interaction context;
- focus/ring emphasis;
- meaningful selected emphasis;
- small active indicators when neutral styling is insufficient.

Keyboard focus in the Desktop workbench SHOULD read like application chrome,
not a browser selection box. Preserve `:focus-visible` for keyboard access, but
keep routine controls to a thin, restrained, inset semantic ring. Text-entry
controls should not add a focus ring. Avoid thick external rectangles or
glowing rings around ordinary buttons, tabs, rail icons, links, and menu rows.

Do NOT use primary for every button, every icon, every navigation item, or passive status text.

### Neutral surfaces

Use `background` for the application canvas.

Use `card` for a contained functional surface that needs separation from the
canvas but is not part of the persistent IDE workbench.

Use `chrome` for persistent titlebar/status/rail surfaces and `chrome-hover` for
their local hover treatment.

Use `panel` for integrated workbench panes and secondary pane regions. Use
`panel-strong` for inset editor/input surfaces, `panel-hover` for hoverable rows,
and `panel-selected` for quiet selected-state emphasis.

Use `code` plus `code-border` for code, tool output, diffs, previews, and other
sustained technical reading surfaces.

Use `chat-user` plus `chat-user-border` for the user prompt block. It should
remain distinct from assistant prose without reading like a messenger bubble.

Use `selection` plus `selection-foreground` for native text selection. Selection
must remain clearly visible without becoming a saturated primary block; in dark
mode prefer a restrained blue-tinted layer while keeping normal readable text.

Document-style surfaces (the transcript and Preview Markdown/source text and
its edit textarea) use the same background highlight, including links, inline
code and syntax tokens. Do not replace the background with glyph-only color
changes: selection must remain visible across mixed content. Native WebKit
wrapped-line selection geometry inside text surfaces is accepted, but transcript
layout boxes and outer margins must not paint selection backgrounds. Keep the
chat's horizontal gutters outside the text container (margins, not padding),
preserving alignment with the composer. The inner transcript column is a paint
containment boundary; margins alone do not bound WebKit selection-gap painting.
Keep native selection and Copy.

Use `muted` for generic subdued content only when none of the more specific
workbench roles above applies.

Use `popover` for elevated transient UI such as menus, dialogs, and popovers.

Use `sidebar` for persistent navigation/utility chrome where a distinct desktop region is needed.

In dark mode, adjacent persistent regions SHOULD remain visibly separable.
Prefer subtle but legible differences between `background`, `card`, `popover`,
and `sidebar`, with borders strong enough to define pane geometry without
becoming bright outlines.

Before the frontend bundle renders, the native window and initial document MUST
paint with the `background` color for the current system color scheme. In
particular, a dark-system launch must not expose the webview's default white
surface while Pix is starting.
On macOS, create windows hidden and reveal them only after the initial document
has loaded; setting the native background alone does not cover WKWebView's
unpainted surface. See [Desktop startup theme](workbench/desktop-startup-theme.md).

## 5. Typography

Primary UI font: the **native system UI font** (`-apple-system` /
SF Pro on macOS). Pix Desktop is a native IDE window, not a branded web page:
do not bundle a display/brand typeface for chrome or prose.

Technical font: **Geist Mono**.

Use Geist Mono for:

- code;
- commands;
- file paths;
- technical identifiers;
- logs;
- tool output;
- terminal-like content.

Do not use monospace for the whole application.

Build hierarchy with weight, spacing, and muted foreground before introducing many font sizes.

UI copy SHOULD remain compact and direct.

Desktop application chrome MUST NOT render text below 12 px. The theme maps
Tailwind's size utilities onto the native macOS scale: `text-xs` = 12 px for
compact controls, metadata, paths, status text, diffs, terminals, and other
dense technical chrome; the 13 px body default and `text-sm` for ordinary UI
text; `text-base` = 14 px for longer readable content; `text-lg` = 16 px and
`text-xl` = 18 px for prominent empty-state or section headings. Keep `rem` at
16 px so spacing utilities are unaffected. Prefer those steps over one-off
arbitrary pixel sizes.

Preview source code is a sustained reading surface: it uses 13 px Geist Mono
with a 1.7 line height, medium-weight keywords, italic comments and a quiet
12 px line-number gutter that brightens for the hovered line, on the shared
`code` background (`--source-surface` aliases it; the theme changes text roles,
not the surface). Syntax colors come from the `--sh-*` role tokens in
`desktop/src/styles.css`: a crisp IDE light palette, and a warm Darcula-style
night palette (orange keywords, yellow functions, green strings, purple
properties, blue numbers, grey comments); each role keeps about 4.5:1 or better
contrast on `code`. Pix refines Sugar High tokens: names followed by `(` use
`--sh-function` and numeric literals `--sh-number`; types keep `--sh-class`.
Inline Explain notes and the module summary use the `--annotation-*` tokens.

Global element defaults (`font: inherit`, `white-space`, `cursor`) MUST live in
`@layer base`. Unlayered element rules silently beat every Tailwind utility, so
a component's `text-xs` or `cursor-*` would otherwise be ignored. Rich document content such as Markdown may use its own heading
hierarchy, but supporting inline text and captions still keep a 12 px floor.

## 6. Radius, borders, and elevation

The semantic theme uses a compact editor-oriented base radius (6 px) with a
fixed small scale: `rounded-sm` 3 px, `rounded-md` 4 px, `rounded-lg` 6 px,
`rounded-xl` 8 px. Persistent panes and ordinary controls should feel precise
rather than soft; attached workbench regions use no radius at all.

Use smaller semantic radii for controls and larger semantic radii for composed surfaces.

Guidance:

- controls: `rounded-sm` or `rounded-md`;
- input/composer surfaces: `rounded-md` or `rounded-lg`;
- dialogs and substantial floating surfaces: usually `rounded-lg`;
- `rounded-xl` and larger require a specific composed/floating-object reason;
- avoid pill shapes unless the semantic object is actually a chip/tag/status capsule.

Prefer a subtle border before adding a shadow.

Use shadows only to communicate elevation. Do not stack strong borders and strong shadows together.

### 6.1 Native pointer behavior

Buttons, tabs, menu rows, tree rows, and other controls keep the default arrow
cursor, as in native macOS applications. The pointing-hand cursor is a web
hyperlink affordance and is reserved for real links (`a[href]`). Do not add
`cursor-pointer` to controls. Images and links are not draggable by default,
and the window does not rubber-band/overscroll.

## 7. Spacing and density

Design for a desktop window, not a marketing page.

Prefer compact controls and stable pane geometry.

Typical local spacing SHOULD cluster around Tailwind's standard 1–4 spacing steps. Larger spacing is appropriate for section separation, empty states, or modal composition.

Do not create large empty whitespace solely to make the UI look "premium".

### One-shot action feedback

Show one-shot action results (success, information, warning, or error) through
the shared Desktop toast/notification center rather than temporary inline panel
status. Keep form validation and persistent state beside the control that owns
them. Handled errors that should not show a toast go to the diagnostic reporter
through `toasts.report(error)`. Toasts render above native modal dialogs
(see [modal dialogs](workbench/desktop-modal-dialogs.md)).

## 8. Application layout

Prefer persistent desktop regions:

- tab/title area;
- sidebar when navigation breadth warrants it;
- main content/workspace;
- contextual toolbar when actions are persistent;
- bottom status region for low-priority runtime information;
- independently scrollable transcript/content panes.

Keep the application window itself stable. Prefer scrolling inside content regions rather than allowing the entire desktop shell to behave like a web page.

### 8.1 Desktop application model

Treat the product as a stable workbench:

```text
window
├─ titlebar / session tabs
├─ activity rail + optional navigation pane
├─ primary workspace
│  ├─ transcript/document surface
│  └─ anchored composer/editor
├─ optional contextual inspector
└─ compact status chrome
```

Transient surfaces (menus, context menus, pickers, popovers, dialogs, drag
previews) live above this workbench rather than reshaping it.

Every substantial surface must be classifiable as either:

- **attached** — persistent workbench geometry with shared edges and separators;
- **floating** — transient/elevated UI where radius and shadow communicate layer.

Attached panes MUST NOT use card geometry merely for decoration. In particular,
sidebar, workspace, composer region, inspector, titlebar/tab strip, and status bar
should feel structurally connected.

### 8.2 Desktop density scale

Prefer a small repeated geometry vocabulary:

- titlebar/session tabs: `36px`;
- compact pane headers/toolbars: `32–36px`;
- status bar: approximately `28px`;
- compact icon actions: `24–28px`;
- navigator/menu/tree rows: `24–30px`;
- ordinary desktop form controls: `28–32px` by default;
- composed modal form controls may reach `36px` when readability warrants it.

These are Pix defaults rather than universal hit-target requirements. The goal is
consistent desktop density, not making every control the same size.

### 8.3 Scroll ownership

The shell remains fixed to the window. Long-lived regions own their scroll:

- transcript/editor;
- file/project explorer;
- task/source-control/registry panes;
- inspectors;
- menus/pickers when their contents exceed their bounds.

Pane headers, title/tabs, composer chrome, and status chrome should remain stable
while their corresponding content scrolls. Avoid ambiguous nested scrolling.

### 8.4 Editor work surfaces

Long-lived, navigable work belongs in the primary workspace rather than in a
modal simply because it was opened from another surface.

Use an editor tab when the user is expected to inspect, navigate, edit, review,
or repeatedly switch away from and back to the content. Current examples are:

- the active conversation editor;
- project/local file and media preview;
- Source Control diff/review.

Pix uses **one top workbench tab strip** for all long-lived work surfaces.
Tabs are flat, full titlebar height, and separated by hairline borders like an
editor tab bar. The active tab merges into the workspace background and carries
a 1 px primary indicator on its top edge; inactive tabs stay on the chrome
surface. Do not round tab tops or float tabs as pills.
Conversation sessions, Preview, and Git Diff appear as sibling tabs in that one
strip; do not add a second editor-tab row inside the workspace.

Shared presentation does not mean shared lifecycle:

- session tabs own conversation/runtime identity and keep the existing
  ACP/Desktop/TUI membership, persistence, and close semantics;
- Preview and Git Diff are workspace-scoped UI tabs and MUST NOT enter session
  snapshots, saved-session pickers, ACP session maps, or TUI tab metadata;
- selecting Preview/Diff keeps the underlying active conversation runtime intact;
- selecting a session tab activates that conversation and shows the conversation
  work surface.

When practical, open Preview/Diff adjacent to the tab that launched them while
preserving the canonical relative order of session tabs. This gives ordinary IDE
tab locality without allowing UI-only tabs to rewrite session synchronization.

When a stateful workbench tab is merely switched away from, keep its mounted state
when practical so drafts, scroll position, media playback state, and review
output do not reset merely because focus moved to another editor.

Do not open a modal for a document/diff surface that needs browser-like history,
editor shortcuts, independent scrolling, or prolonged comparison. Closing an
auxiliary workbench tab must move focus to a logical neighboring workbench tab;
session closure still follows the session lifecycle even when the visible focus
fallback is Preview or Git Diff.

## 9. Panels and cards

Do not wrap every section in a card.

Use a card/panel only when it provides one of these functions:

- groups a coherent task;
- separates editable/interactive state from the canvas;
- communicates elevation;
- creates a distinct detail/inspector region.

Otherwise use spacing, typography, and separators.

Pane headers follow the IDE section-header convention: a 36 px row on the pane
surface with an uppercase, letter-spaced, 12 px semibold muted title and quiet
24 px icon actions. Do not put filled primary buttons in pane headers.

Inline notifications that belong to a workspace (errors, reconnect prompts)
attach as full-width strips under the tab strip with a bottom border, not as
inset floating cards.

Default **attached workbench pane** recipe:

```text
bg-panel
text-foreground
border-border on the shared pane edge that needs separation
no outer shadow
no outer radius where the pane attaches to other workbench regions
```

Default **floating/contained** recipe when genuine elevation/containment is needed:

```text
bg-popover text-popover-foreground
border border-border
rounded-md or rounded-lg
shadow-xs / shadow-md only when elevation is semantically meaningful
```

Do not use `rounded-xl` as the generic answer for grouping. Add a shadow only
when the surface needs actual lift.

## 10. Buttons and actions

Within one local interaction context, there SHOULD normally be one visually dominant primary action.

Primary action:

```text
bg-primary text-primary-foreground
```

Treat these as a paired contract. Global element selectors MUST NOT override the
semantic foreground or background chosen by the component. The enabled action
should read as crisp and flat: avoid permanent bevels, glossy borders, or shadows
that make an ordinary control look raised or metallic. Verify the rendered color
pair, not only the class names.

Secondary actions SHOULD use neutral semantic surfaces or ghost treatment.

Destructive actions MUST be visually distinguishable from primary actions and
SHOULD not reuse the primary accent as a substitute for destructive semantics.

Toolbar actions SHOULD generally be quiet until hover/active state.

New or migrated count badges and empty-state messages SHOULD reuse the shared
classes from `desktop/src/lib/status-text.ts`:
`countBadgeClass` is a neutral, monospace count pill; `emptyStateClass` is the
standard centered, muted message treatment for panes and dialogs; and
`compactEmptyStateClass` is the tighter empty message treatment for popup
listboxes. Keep these shared geometries consistent rather than reintroducing
per-component spacing or typography drift.

New or migrated compact Desktop icon actions SHOULD use the shared
`iconButtonClass(size, surface, options)` helper in
`desktop/src/lib/icon-button.ts`: `sm` is 24 px, `md` is 28 px; surfaces are
`chrome`, `panel`, or `popover`; and `tone: "danger"` supplies destructive
hover semantics. Add component-specific classes through `extra` rather than
rebuilding shared geometry. Do not add per-button focus-outline utilities: the
global visible `:focus-visible` ring provides keyboard focus treatment.

## 11. Inputs and composer UI

Inputs SHOULD use semantic border/input/ring tokens.

Textareas MUST NOT expose the browser's native resize handle. Persistent editor
surfaces own their geometry, and compact textareas that need to grow should do so
automatically up to a bounded height before enabling internal scrolling.

All Desktop field, filter, toolbar, and dialog dropdowns MUST use the shared
Pix-styled `TaskFieldSelect` popup/listbox, with a visible Lucide chevron,
keyboard navigation, dismissal, focus restoration, and viewport-aware
positioning. Its trigger supports `xs`, `sm`, and `md` sizes; `field` and `ghost`
variants; optional monospaced labels and a leading snippet; and configurable
placeholder, search/empty-state labels, popup minimum width, and trigger classes.
Searchability is opt-in at each call site. Tab closes the popup without trapping
focus, and `onChange` fires only when the selected value changes. Do not
introduce raw HTML `<select>` controls or
system option menus in application panels, toolbars, filters, dialogs, or settings.
`appearance-none`, a semantic background, or a custom chevron over a native
`<select>` is NOT a substitute: the opened menu must also match Pix. Exceptions
require an explicit user requirement, not implementation convenience. A
specific explicit user requirement may call for a native/system macOS menu;
such a menu is limited to that specified action surface. Browser previews may
retain a styled DOM fallback. All
legacy native selects have been migrated; keep the native-select regression
inventory empty. Verify both closed and opened states in light and dark Desktop
WebViews.

Focused controls MUST have a visible focus state. Text-entry controls (`input`
and `textarea`) are the exception: they MUST retain native focus and
caret semantics without a global outline, border, or ring frame. Buttons and
other keyboard-navigated controls retain the visible focus treatment.

Composer surfaces may read as a distinct card-like work surface, but should not become visually heavier than the transcript/content above them.

Place send/submit emphasis inside the composer rather than coloring the entire composer with primary.

## 12. Navigation, tabs, and selection

Persistent navigation SHOULD primarily use neutral surfaces.

Selected state can be communicated with:

- surface change;
- text contrast;
- border relationship;
- restrained primary indicator.

Do not flood active navigation rows with primary unless the local design specifically requires it.

Keyboard focus and selected/active state are separate and MUST remain visually
distinguishable. Selection persists when focus leaves a selected tab/list/tree
item; focus indicates where keyboard input currently acts.

For true composite widgets:

- `Tab` / `Shift+Tab` move between meaningful components;
- arrow keys move inside tablists, menus, trees, grids, radio groups, and similar
  composites;
- `Home` / `End` move to the first/last item where conventional;
- `Escape` dismisses the topmost transient surface where expected;
- closing/removing the focused object moves focus to a logical neighbor;
- dismissing a transient surface restores focus to its invoker when possible.

Do not add ARIA composite roles without implementing their keyboard behavior.

Tree/navigation specifics:

- a file/project tree is one Tab stop, not one Tab stop per visible row;
- Up/Down move between visible rows and Home/End move to the visible bounds;
- Right expands a collapsed directory, then moves into its first visible child
  when already expanded;
- Left collapses an expanded directory, otherwise moves to its visible parent;
- type-ahead moves focus by visible item label without changing selection;
- file selection/open state stays distinct from keyboard focus;
- secondary pointer actions on a tree row need a keyboard route that does not
  create another Tab stop for every row.

The Workspace Activity Bar is a vertical toolbar composite. Only its current
roving item participates in the normal Tab order; Up/Down/Home/End move focus
without activating a destination, while Enter/Space/click performs activation.

### 12.1 Commands and context actions

Choose command surfaces intentionally:

- frequent local command → toolbar/stable pane action;
- contextual command → context menu plus optional hover accelerator;
- global/frequent command → command picker/menu and shortcut;
- secondary/rare command → menu/overflow;
- destructive command → destructive semantics, with confirmation or undo where
  the risk warrants it.

Hover-only UI must not be the only path to a critical command. Prefer one command
definition that can feed toolbar, menu, context-menu, and shortcut surfaces.

Menus use one keyboard contract across the application:

- opening from the keyboard focuses an appropriate enabled item;
- Up/Down wrap across enabled items and skip disabled commands;
- Home/End jump to the first/last enabled item;
- printable-key type-ahead searches visible command labels;
- Escape dismisses and restores focus to the invoker;
- Tab dismisses rather than trapping focus inside the menu.

Command identity MUST be stable and independent of presentation copy. Prefer
namespaced ids (`session.new`, `composer.focus`, `message.copy`) with centralized
metadata for label, description, scope, search keywords, shortcut, and destructive
semantics. Stateful components still own enablement and execution when they own
the underlying state; centralizing command metadata does not justify moving all
application state into a global store.

The command palette, shortcut hints, and keyboard dispatcher SHOULD derive from
the same command metadata. Do not maintain a second list of shortcut strings or
palette labels by hand.

### 12.2 Resizable panes and spatial memory

Persistent secondary panes such as sidebars and inspectors SHOULD be resizable
when width materially affects repeated work.

Resizable panes need:

- sensible minimum and maximum widths;
- a separator hit target wider than the visible one-pixel divider;
- pointer resizing;
- keyboard resizing when the separator is focusable;
- visible hover/focus affordance;
- best-effort persistence of the preferred size;
- clamping restored size to current window constraints.

At narrow widths, collapse or overlay secondary panes before crushing the primary
workspace.

### 12.3 Disclosures and accordions

Every expandable/collapsible disclosure trigger **MUST** include an explicit,
always-visible Lucide chevron. This applies to native `<details>/<summary>`
and custom accordions in dialogs, settings, sidebars and the transcript.
Use the established `ChevronRight` collapsed → 90° rotated expanded pattern,
or `ChevronDown` with equivalent open-state rotation. The icon is functional
state communication, **not optional decoration**.

Do not rely on the browser's default disclosure triangle, a text label, a
counter, a plus icon, hover styling, or a border as the only expand/collapse
affordance. Hide native summary markers when drawing a custom chevron and
keep the icon aligned with the label using compact semantic spacing and muted
theme color. Preserve native summary Enter/Space behavior, keyboard focus and
visible focus feedback; state change MUST rotate the chevron, with
reduced-motion handling for animation.

Before shipping a new or changed disclosure, verify both open and closed
states and run the Desktop disclosure-chevron regression test. Do not add
unmarked `<summary>` controls.

Git attached-pane `<details>` disclosures SHOULD use the shared
`paneDisclosureClass` and `paneDisclosureSummaryClass` from
`desktop/src/lib/disclosure.ts`; retain the visible, state-rotating chevron in
each summary.

## 13. Dialogs, popovers, and menus

Transient elevated UI SHOULD use `popover` semantics.

Dialogs need:

- clear title hierarchy;
- concise explanatory text;
- obvious primary/secondary action ordering;
- keyboard-safe focus behavior;
- restrained shadow and backdrop.

Reserve modal dialogs for bounded decisions or short configuration flows. A
modal should block the workbench because the user must resolve or dismiss that
decision before continuing, not merely because the content is visually large.

In the WebView, prefer native `<dialog>.showModal()` for true modals when its
behavior fits the product. Let the platform own focus containment, then add only
the application lifecycle Pix actually needs: intentional initial focus,
Escape/cancel semantics, backdrop dismissal where safe, and focus restoration to
the invoker.

Decision/configuration dialogs SHOULD use semantic forms when they have a natural
default action. `Enter` should submit the primary action from ordinary form
controls without requiring a pointer click; textarea Enter keeps its text-editing
meaning.

Avoid oversized modal padding and huge dialog titles.

New Desktop modal shells and footer actions SHOULD reuse the shared classes in
`desktop/src/lib/dialog.ts`: `modalBackdropClass`, `dialogCancelButtonClass`,
`dialogPrimaryButtonClass`, and `dialogDestructiveButtonClass`. The backdrop
uses the semantic overlay token; rely on the global `:focus-visible` ring rather
than adding per-action outline utilities.

## 14. Conversation UI

Assistant content SHOULD remain close to the application canvas and prioritize readability.

User messages may use a contained neutral card/bubble, but should stay compact and avoid consumer-messenger styling.

User turns SHOULD remain on the shared left axis and be identifiable by a
restrained theme-aware 3px left accent and a slightly contrasting card surface,
without a separate author-label or icon row. Leave more space before a new user turn than between
its message and tool activity. Keep message actions and Markdown content intact.

Tool calls, reasoning details, logs, and code SHOULD visually recede from primary conversational content through muted surfaces and Geist Mono where appropriate.

Conversation spacing MUST prioritize user/assistant turns over service telemetry.
Collapsed thinking rows, tool groups, tool rows, and lightweight runtime/status
entries SHOULD use compact line-height and tight vertical gaps so repeated
operations scan like IDE activity rather than separate chat messages. Expanded
technical bodies may use slightly more room for readability, but SHOULD remain
denser than assistant prose. Do not globally tighten assistant/user Markdown to
achieve service density.

When service telemetry sits between conversational turns, the gap above and
below it SHOULD be visually balanced. Do not leave a large assistant-message
margin above a compact tool/thinking row and a much smaller gap below it.

Thinking activity MUST remain visible when the model reports a reasoning block,
even when the provider exposes no readable reasoning body. In that case show the
compact `thinking` activity row without inventing reasoning text. Persisted
history SHOULD retain available thinking blocks instead of silently dropping
them.

Running state indicators SHOULD be small and restrained.

The conversation composer dock (including activity and queued messages) MUST
share the transcript column's centered maximum width and responsive horizontal
insets. Its panel background may span the pane, but the input frame MUST NOT be
wider than the message content area. Embedded task editors are not constrained
by the conversation column.
Alignment MUST use the transcript's usable scrollport width, excluding any
reserved vertical scrollbar gutter, rather than the full pane width.

Queued-message rows SHOULD sit directly above the composer inside its dock,
below the running activity/status indicator. Each row uses the composer's
rounded frame, semantic input border, and stronger panel background, aligned
with the composer edges; keep the queue stack height bounded and scrollable.
Queued-message rows above the composer SHOULD omit visible `paused` and
`steering` text badges; retain their state icons, accessible status labels, and
message actions. Other queue-source labels remain visible.

Collapsed activity names and their disclosure chevron SHOULD use the same muted
tone as elapsed time. Do not add a horizontal separator between an activity group
and the following assistant message.

The transcript MUST NOT use top/bottom gradient fading or CSS masking to obscure
content near the scroll edges. Content should remain fully opaque up to the pane
boundaries; separation from surrounding chrome should come from layout,
spacing, and borders instead.

The transcript's jump-to-latest indicator MUST be visible only when the pane
can scroll and the current position is not near its bottom.

Automatically detected file-like Markdown text MUST remain non-interactive until
the target is validated as an existing file. Perform that validation lazily near
the viewport and asynchronously; transcript rendering and scrolling must never
wait for filesystem validation. Missing, stale, or unresolvable paths remain
ordinary text/code rather than clickable file links. One bounded exception: a
file found less than two minutes ago may be shown as a link after a remount
without a new check, even if an agent or terminal removed it meanwhile.

When streaming Markdown rerenders replace a previously confirmed file-link
candidate, it MUST be restored as a file link in the scheduled render microtask
before the next paint, rather than flashing back to candidate/plain text.
Validation remains lazy and asynchronous; a cached confirmation must not cause a
new filesystem request or block rendering.

## 15. States

Interactive components MUST account for applicable states:

- default;
- hover;
- focus-visible;
- active/selected;
- disabled;
- loading;
- error/destructive.

Do not use hover as the only way to expose critical state or meaning.

## 16. Motion

Motion is functional feedback, not decoration.

Prefer short opacity/color/transform transitions.

Endless animations MUST animate only `transform` or `opacity`, on an HTML element
or a whole `<svg>`. In WebKit an animated background or an animated child inside
an SVG updates the whole page on every frame, about 20% of a CPU core with a long
chat open.

Avoid large entrance animations, springy marketing motion, continuous decorative movement, and animated gradients.

Respect `prefers-reduced-motion` for nonessential movement.

## 17. Accessibility

Use semantic HTML.

Actions use buttons; navigation uses links when navigation is real.

Form controls require accessible labels.

Maintain visible focus indicators.

Do not remove outlines without an equivalent focus-visible treatment.

Use ARIA only where native semantics are insufficient.

## 18. Light and dark modes

Every new surface, border, text color, and interaction state MUST work in both
supported palettes: Claude+-derived light mode and the cool high-contrast dark
mode defined by the semantic tokens in `desktop/src/styles.css`.

Desktop's global `desktop.theme` setting selects **System** (the default),
**Light**, or **Dark** in Settings → General. Pix applies this preference through
the native Tauri app theme, so the WebView's `prefers-color-scheme` follows the
selection. The preference is applied when the app mounts and refreshed when
the window gains focus or Desktop configuration changes; System follows the
operating-system appearance.

Dark mode SHOULD favor:

- near-black charcoal canvas surfaces rather than warm brown-black neutrals;
- brighter foreground text and clearer muted text hierarchy;
- crisp but restrained pane and control borders;
- a cool blue primary/focus accent;
- distinct card, popover, sidebar, and hover surfaces instead of collapsing
  them into one dark tone;
- readable status/tool colors with enough chroma to remain distinguishable on
  the dark canvas.

Never fix a dark-mode problem by adding a one-off hard-coded color when a semantic token can express the role.

## 18.1 Platform-aware desktop behavior

Pix uses one cross-platform visual identity, but platform interaction conventions
remain part of the product contract.

- Keep native minimize/maximize/close controls where practical.
- Maintain real draggable titlebar space that does not overlap buttons/inputs.
- On macOS, reserve and verify traffic-light geometry in the actual Tauri window.
- Prefer native/transparent/overlay titlebar approaches when they satisfy the
  requirement; a fully custom titlebar can sacrifice system window behavior.
- Use `Command` conventions on macOS and `Control` conventions on Windows/Linux
  for primary shortcuts.
- Do not intercept system/WebView shortcuts without a strong product reason.

## 19. Legacy CSS and migration

Existing CSS does not need a wholesale rewrite.

When touching existing UI:

- preserve working behavior;
- migrate visual values to semantic tokens when it improves consistency;
- use Tailwind for new UI or substantial component changes;
- do not perform unrelated style migrations.

For a broad migration from web-like UI to native desktop behavior, use this order:

1. classify attached vs floating surfaces;
2. fix shell and scroll ownership;
3. normalize geometry/density;
4. fix focus lifecycle and composite keyboard behavior;
5. consolidate commands/context actions;
6. add resize/collapse persistence to useful panes;
7. flatten unnecessary cards/radii/shadows;
8. tune palette and micro-polish last.

This migration order is preferred over a cosmetic palette-only redesign.

## 20. Design review questions

Before considering a UI task complete, ask:

1. Does the result look like the same application as the neighboring UI?
2. Are semantic theme tokens used instead of new arbitrary visual values?
3. Is the active theme's primary accent reserved for meaningful emphasis?
4. Did I create unnecessary cards, borders, pills, or shadows?
5. Is the information density appropriate for a desktop productivity tool?
6. Does the visual hierarchy make the primary task/action obvious?
7. Do light and dark modes both work?
8. Are hover, focus-visible, disabled, loading, and error states covered where relevant?
9. Does the narrow desktop window remain usable?
10. Did I avoid redesigning unrelated UI?
11. Are focus and selected state distinct, and does focus return somewhere logical after closing/removing UI?
12. Are important contextual commands reachable without hover alone?
13. Do resizable/secondary panes preserve the primary workspace and useful spatial memory?
14. Does each large region clearly read as attached workbench geometry or intentional floating UI?

<!-- pix:wiki-check {"version":1,"status":"clear","contentHash":"29e6e245496ff4b24e99159c3addba434a9ea8bedea1d709d31401b209939103","checkedAt":"2026-10-30T23:29:27.895Z","modelRef":"zai/glm-5.3-flash","scope":"retrieved-passages","checkedSources":12,"candidateSources":61,"reportLanguage":"ru"} -->
