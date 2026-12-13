/**
 * Ready-made blocks for the CSS box in Settings → Appearance → Display. A
 * preset is ordinary CSS dropped into that box between two marker comments, so
 * it can be read, edited and taken out again like anything typed there —
 * switching it off removes exactly the block and leaves the rest alone.
 *
 * They restyle the chrome through the `--panel-*` and `--menu-*` variables in
 * assets/css/layers.css rather than by out-ranking its rules, which the box is
 * unlayered and never could; `bun run check:theme` holds the names together.
 */

export interface CssPreset {
  id: string
  title: () => string
  css: string
  /**
   * What refracts, where the engine can draw it (plugins/lens.client.ts): each
   * match gets `--lens`, a filter fitted to its size, for the CSS to put in
   * its backdrop-filter. Elsewhere the variable is never set.
   */
  lens?: string
  /**
   * What catches the light where the mouse is (plugins/glint.client.ts): each
   * match gets `--glint-x` and `--glint-y`, where the mouse last was over it.
   */
  glint?: string
}

export const CSS_PRESETS: CssPreset[] = [
  {
    id: 'liquid-glass',
    title: () => $t('Liquid glass'),
    lens: [
      '.v-btn:is(.v-btn--variant-tonal, .v-btn--variant-outlined)',
      '.v-main header .v-btn--icon',
      '.v-btn-toggle',
      '.v-tabs--inset',
      '.segment',
      '.v-field:is(.v-field--variant-solo-filled, .v-field--variant-solo, .v-field--variant-filled)',
      '.v-switch__thumb',
      '.v-slider-thumb__surface',
      '.v-menu > .v-overlay__content > :is(.v-card, .v-list, .v-sheet)',
      '.bottom-bar',
    ].join(', '),
    glint: '.v-btn, .v-chip, .v-list-item, button[aria-pressed]',
    css: `/* Liquid glass, after iOS 26 and GlassKit's CSS-only take on it (MIT):
   clear panes that lift the colour behind them, light caught on every rim,
   capsules for controls, and a clear drop of glass over whatever is chosen. */
:root {
  --panel-tint: 30%;
  --panel-filter: blur(22px) saturate(210%) brightness(1.08);
  --menu-tint: 46%;
  --menu-filter: blur(26px) saturate(210%) brightness(1.08);

  /* The rim: a bright crescent top-left, a fainter one bottom-right, a hairline
     round the rest and a glow inside, which is what turns a flat fill into a
     thick piece of glass. The dark hairline outside only shows on a light theme. */
  --lg-rim:
    inset 1.5px 1.5px 0.5px -1px rgb(255 255 255 / 0.5),
    inset -1.5px -1.5px 0.5px -1px rgb(255 255 255 / 0.25),
    inset 0 0 0 1px rgb(255 255 255 / 0.08),
    inset 0 0 14px rgb(255 255 255 / 0.05),
    0 0 0 0.5px rgb(0 0 0 / 0.08);
  --lg-rim-bright:
    inset 2px 2px 1px -1.5px rgb(255 255 255 / 0.8),
    inset -2px -2px 1px -1.5px rgb(255 255 255 / 0.4),
    inset 0 0 0 1px rgb(255 255 255 / 0.16),
    inset 0 0 16px rgb(255 255 255 / 0.1),
    0 0 0 0.5px rgb(0 0 0 / 0.1);
  /* Outer shadows only where nothing clips them: a chip row or a tab strip
     scrolls, hides its overflow, and cuts a glow off flat at the bottom. Those
     keep the rim, which is drawn inside. */
  --lg-drop: 0 18px 50px rgb(0 0 0 / 0.3);
  --lg-drop-sm: 0 2px 8px rgb(0 0 0 / 0.16);
  /* Light lying across the face of the glass, and the clear glass itself. */
  --lg-sheen: linear-gradient(165deg, rgb(255 255 255 / 0.14), rgb(255 255 255 / 0.04) 42%, rgb(255 255 255 / 0.01) 62%, rgb(255 255 255 / 0.06));
  --lg-fill: color-mix(in srgb, rgb(var(--v-theme-surface)) 26%, transparent);
  /* The drop: the theme's brightest surface, a highlight up top and the
     caustic it throws at the bottom. */
  --lg-drop-fill: color-mix(in srgb, rgb(var(--v-theme-surface-bright)) 60%, transparent);
  --lg-drop-gloss:
    radial-gradient(60% 55% at 32% 12%, rgb(255 255 255 / 0.3), transparent 70%),
    radial-gradient(75% 60% at 50% 112%, rgb(255 255 255 / 0.16), transparent 70%);
  --lg-gloss: linear-gradient(180deg, rgb(255 255 255 / 0.32), rgb(255 255 255 / 0) 58%);
  --lg-blur: blur(12px) saturate(190%);
  --lg-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --lg-motion: 1;
}

/* Where the engine can bend the picture behind the glass (html.lens), the
   controls are clear glass as Apple's are: a frost would blur away everything
   there was to bend. Elsewhere they stay frosted. */
html.lens {
  --lg-blur: blur(2px) saturate(180%);
}

/* A television's GPU pays for every blur, so the small controls go without. */
html:is(.tv, .reduce-effects) {
  --lg-blur: none;
}

/* Every landing and swell is timed by --lg-motion, so one switch stills them
   all. The app's own switch stops transitions but not animations, which it
   leaves alone for the sake of its spinners. Asked for less motion, the
   springs stop overshooting too. */
html.reduce-effects {
  --lg-motion: 0;
}

@media (prefers-reduced-motion: reduce) {
  :root {
    --lg-motion: 0;
    --lg-spring: ease;
  }
}

/* On a light theme white light barely shows against the glass, so its edge is
   drawn darker and its shadows lighter, as iOS does by day. */
html.light {
  --lg-rim:
    inset 1.5px 1.5px 0.5px -1px rgb(255 255 255 / 0.9),
    inset -1.5px -1.5px 0.5px -1px rgb(255 255 255 / 0.6),
    inset 0 0 0 1px rgb(255 255 255 / 0.35),
    inset 0 0 14px rgb(255 255 255 / 0.25),
    0 0 0 0.5px rgb(0 0 0 / 0.12);
  --lg-rim-bright:
    inset 2px 2px 1px -1.5px rgb(255 255 255 / 1),
    inset -2px -2px 1px -1.5px rgb(255 255 255 / 0.7),
    inset 0 0 0 1px rgb(255 255 255 / 0.5),
    inset 0 0 16px rgb(255 255 255 / 0.35),
    0 0 0 0.5px rgb(0 0 0 / 0.14);
  --lg-drop: 0 18px 50px rgb(0 0 0 / 0.14);
  --lg-drop-sm: 0 2px 8px rgb(0 0 0 / 0.1);
  --lg-sheen: linear-gradient(165deg, rgb(255 255 255 / 0.5), rgb(255 255 255 / 0.18) 42%, rgb(255 255 255 / 0.08) 62%, rgb(255 255 255 / 0.25));
  --lg-fill: color-mix(in srgb, rgb(var(--v-theme-surface)) 40%, transparent);
}

/* Material's ink ripple is the one press effect that isn't glass: the glass
   gives a little instead, and catches more light while it is held. */
.v-ripple__container {
  display: none !important;
}

/* --- Panes: the sidebar, the bars, menus and dialogs --- */
.panel,
.v-overlay__content > :is(.v-card, .v-list, .v-sheet) {
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim), var(--lg-drop);
}

.v-overlay__content > :is(.v-card, .v-list, .v-sheet) {
  border-radius: 26px !important;
  animation: lg-in calc(420ms * var(--lg-motion)) var(--lg-spring);
}

@keyframes lg-in {
  from {
    opacity: 0;
    transform: scale(0.9);
  }
}

.v-overlay__content > .v-list {
  padding: 6px;
}

/* A sheet floats clear of the screen's edges, round all the way, and rises
   without swelling: it already slides. */
.v-bottom-sheet > .v-bottom-sheet__content.v-overlay__content {
  width: calc(100% - 16px);
  margin-bottom: 8px;
  border-radius: 26px;
  box-shadow: var(--lg-drop);
}

.v-bottom-sheet > .v-overlay__content > :is(.v-card, .v-sheet) {
  animation: none;
}

/* A menu bends what is behind it where the engine can (the lens list). */
html:not(.reduce-effects) .v-menu > .v-overlay__content > :is(.v-card, .v-list, .v-sheet) {
  backdrop-filter: var(--menu-filter) var(--lens,);
}

html:not(.reduce-effects) .bottom-bar {
  backdrop-filter: blur(14px) saturate(200%) brightness(1.06);
}

/* Where the engine can bend the picture, the phone's bar keeps less blur so
   there is a picture to bend: the posters scrolling under it, as under iOS
   26's tab bar. */
html.lens:not(.reduce-effects) .bottom-bar {
  backdrop-filter: blur(5px) saturate(200%) brightness(1.06) var(--lens,);
}

.v-navigation-drawer.panel:not(.v-navigation-drawer--rail) {
  margin: 12px;
  width: calc(var(--drawer-width, 236px) - 12px) !important;
  height: calc(100% - 24px) !important;
  border-radius: 28px;
}

/* Collapsed to a rail the sidebar is no surface at all (layers.css), so it
   gets no rim either, or a lone edge is left standing down the page. The stop
   you are on is a drop, as in the phone's bar. */
.v-navigation-drawer--rail.panel {
  background-image: none;
  box-shadow: none;
}

.v-navigation-drawer--rail nav > a {
  border-radius: 20px;
  transition: background-color 0.2s;
}

.v-navigation-drawer--rail nav > a > span:first-child {
  background: transparent !important;
}

.v-navigation-drawer--rail nav > a:is(:hover, :focus-visible):not([aria-current='page']) {
  background-color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 8%, transparent);
}

.v-navigation-drawer--rail nav > a[aria-current='page'] {
  background: var(--lg-drop-gloss), var(--lg-drop-fill);
  box-shadow: var(--lg-rim-bright);
  color: rgb(var(--v-theme-primary));
  animation: lg-pop calc(420ms * var(--lg-motion)) var(--lg-spring);
}

/* Transparent panels move a bare sidebar's column toward the page, which has
   no edge of its own to be inset from. This one floats as a pane again, so it
   is inset from its own rim, the same 8px either side. */
.v-navigation-drawer.panel:not(.v-navigation-drawer--rail) .v-navigation-drawer__content {
  padding-inline-start: 0;
}

.v-navigation-drawer.panel:not(.v-navigation-drawer--rail) .v-list {
  padding-inline-end: 8px;
}

.bottom-bar {
  margin: 0 12px calc(12px + var(--safe-bottom));
  padding-bottom: 0 !important;
  border-radius: 28px;
}

/* iOS 26's tab bar: the tab you are on is a drop around its icon and its
   name together, which lands when you move to it, where MD3 tints a pill
   behind the icon alone. */
.bottom-bar > :is(a, button) {
  margin: 6px 0;
  padding-top: 4px !important;
  padding-bottom: 4px !important;
  border-radius: 999px;
  justify-content: center;
}

.bottom-bar > :is(a, button) > span:first-child {
  background: transparent !important;
}

.bottom-bar > :is([aria-current='page'], button.text-primary) {
  background: var(--lg-drop-gloss), var(--lg-drop-fill);
  box-shadow: var(--lg-rim-bright);
  font-weight: 600;
  animation: lg-pop calc(420ms * var(--lg-motion)) var(--lg-spring);
}

.v-tooltip > .v-overlay__content,
.v-snackbar__wrapper {
  background: var(--lg-sheen), color-mix(in srgb, rgb(var(--v-theme-surface-container)) 72%, transparent);
  color: rgb(var(--v-theme-on-surface));
  backdrop-filter: var(--lg-blur);
  box-shadow: var(--lg-rim), var(--lg-drop-sm);
  border-radius: 999px;
}

.v-snackbar__wrapper {
  border-radius: 22px;
}

/* --- Buttons: capsules that give a little when pressed --- */
.v-btn {
  transition-property: transform, box-shadow, background-color, color, opacity;
  transition-duration: 0.35s;
  transition-timing-function: var(--lg-spring);
}

.v-btn:active:not(.v-btn--disabled, .v-btn--readonly) {
  transform: scale(0.94);
}

.v-btn:active:not(.v-btn--disabled, .v-btn--readonly) > .v-btn__overlay {
  opacity: 0.14;
  background: radial-gradient(circle at 50% 30%, #fff, transparent 75%);
}

/* Filled: tinted glass, its colour lit from above. */
.v-btn:is(.v-btn--variant-elevated, .v-btn--variant-flat):not(.v-btn--disabled) {
  background-image: var(--lg-gloss);
  box-shadow: var(--lg-rim-bright), var(--lg-drop-sm);
}

.v-btn.bg-primary:is(.v-btn--variant-elevated, .v-btn--variant-flat):not(.v-btn--disabled) {
  box-shadow: var(--lg-rim-bright), 0 4px 14px color-mix(in srgb, rgb(var(--v-theme-primary)) 38%, transparent);
}

/* Tonal and outlined: clear glass, still tinted by their own colour. */
.v-btn:is(.v-btn--variant-tonal, .v-btn--variant-outlined) {
  background-color: var(--lg-fill);
  background-image: var(--lg-sheen);
  border-color: transparent;
  box-shadow: var(--lg-rim), var(--lg-drop-sm);
  backdrop-filter: var(--lg-blur) var(--lens,);
}

/* Under the pointer the glass catches the light where the pointer is
   (--glint-x/y, which the app sets from the mouse), rather than
   Material's wash of the text colour. A finger lights it from the top. */
.v-btn:is(.v-btn--variant-tonal, .v-btn--variant-outlined, .v-btn--variant-elevated, .v-btn--variant-flat):hover:not(.v-btn--disabled) > .v-btn__overlay,
.v-chip:hover > .v-chip__overlay,
.v-list-item:hover > .v-list-item__overlay,
/* …and keeps it at rest, so leaving fades the light out. Vuetify fades only
   the overlay's opacity, so a fill that switched back the instant the pointer
   left showed its own instead (the text colour, white on a dark theme) for
   the length of the fade. Not where the overlay is lit for something else. */
.v-btn:is(.v-btn--variant-tonal, .v-btn--variant-outlined, .v-btn--variant-elevated, .v-btn--variant-flat):not(.v-btn--active, :focus-visible, [aria-expanded='true']) > .v-btn__overlay,
.v-btn-toggle > .v-btn--active:not(:focus-visible) > .v-btn__overlay,
.v-chip:not(.v-chip--active, :focus-visible, [aria-expanded='true']) > .v-chip__overlay,
.v-list-item:not(:focus-visible, [aria-expanded='true']) > .v-list-item__overlay {
  background: radial-gradient(circle 64px at var(--glint-x, 50%) var(--glint-y, 0%), #fff, transparent);
}

.v-btn:is(.v-btn--variant-tonal, .v-btn--variant-outlined, .v-btn--variant-elevated, .v-btn--variant-flat):hover:not(.v-btn--disabled) > .v-btn__overlay,
.v-chip:hover > .v-chip__overlay,
.v-list-item:hover > .v-list-item__overlay {
  opacity: 0.2;
}

/* Icons: a bubble of glass under the pointer or the remote, and always on the
   app bar, where iOS keeps its toolbar buttons. */
.v-btn--icon.v-btn--variant-text:is(:hover, :focus-visible),
.v-main header .v-btn--icon.v-btn--variant-text {
  background-color: var(--lg-fill);
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim), var(--lg-drop-sm);
  backdrop-filter: var(--lg-blur) var(--lens,);
}

.v-btn--icon.v-btn--variant-text:is(:hover, :focus-visible) > .v-btn__overlay {
  opacity: 0;
}

/* --- Groups: one capsule, the chosen one a drop of glass inside it --- */
.v-btn-toggle,
.v-tabs--inset,
.segment {
  background: var(--lg-sheen), var(--lg-fill);
  box-shadow: var(--lg-rim), var(--lg-drop-sm);
  backdrop-filter: var(--lg-blur) var(--lens,);
}

.v-tabs--inset {
  --v-tabs-inset-radius: 999px;
  --v-tabs-slider-background: var(--lg-drop-fill);
}

.v-btn-toggle > .v-btn--active,
.v-tabs--inset .v-tab__slider,
.segment-thumb,
button[aria-pressed='true']:not(.segment > button) {
  background-color: var(--lg-drop-fill);
  background-image: var(--lg-drop-gloss);
  box-shadow: var(--lg-rim-bright);
}

.v-btn-toggle > .v-btn--active > .v-btn__overlay {
  opacity: 0;
}

.v-tabs--inset .v-tab--selected,
.segment > button[aria-pressed='true'],
button[aria-pressed='true']:not(.segment > button) {
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

/* A choice under the pointer is a faint drop of its own, lit where the
   pointer is, rather than the flat grey a plain theme marks it with. */
button[aria-pressed='false']:is(:hover, :focus-visible) {
  background:
    radial-gradient(circle 56px at var(--glint-x, 50%) var(--glint-y, 0%), rgb(255 255 255 / 0.14), transparent),
    var(--lg-sheen),
    var(--lg-fill);
  box-shadow: var(--lg-rim);
}

/* Hand-made tab rows (the player's subtitle panel), found by their roles.
   Only the inside is touched: the player's panel is a hole cut in the video
   window, where a shadow or a see-through fill would be sliced off. */
[role='tablist']:not(.v-tabs):has(> [role='tab']) {
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim);
}

[role='tablist']:not(.v-tabs) > [role='tab'][aria-selected='true'] {
  background: var(--lg-drop-gloss), var(--lg-drop-fill) !important;
  box-shadow: var(--lg-rim-bright);
  color: rgb(var(--v-theme-primary)) !important;
  font-weight: 600;
}

/* What was just chosen settles like a drop landing: Vuetify slides the tab
   slider with a scripted transform, and this is the separate scale property, so the
   two stack instead of fighting. Only inside a group being used, so nothing
   jiggles as a page opens. */
.v-tabs--inset:focus-within .v-tab--selected .v-tab__slider {
  animation: lg-land calc(560ms * var(--lg-motion)) ease-out;
}

.v-btn-toggle:focus-within > .v-btn--active,
.v-chip-group:focus-within .v-chip.bg-primary,
.v-list:focus-within > .v-list-item--active {
  animation: lg-pop calc(480ms * var(--lg-motion)) var(--lg-spring);
}

@keyframes lg-land {
  0%, 38% {
    scale: 1;
  }
  58% {
    scale: 1.08 0.9;
  }
  78% {
    scale: 0.97 1.04;
  }
  100% {
    scale: 1;
  }
}

@keyframes lg-pop {
  0% {
    scale: 0.9;
  }
  100% {
    scale: 1;
  }
}

/* --- Lists: the current row is a drop too --- */
.v-list-item--active:not(.v-list-item--disabled) {
  background-color: var(--lg-drop-fill);
  background-image: var(--lg-drop-gloss);
  box-shadow: var(--lg-rim-bright);
}

.v-list-item--active > .v-list-item__overlay {
  opacity: 0;
}

/* In a sidebar or a menu the row under the pointer gets the drop's rim, so
   the light it catches has a pill to sit in instead of floating loose. */
.v-list--nav .v-list-item:not(.v-list-item--active, .v-list-item--disabled):hover {
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim);
}

/* --- Chips: clear, and tinted glass when chosen --- */
.v-chip--variant-tonal {
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim);
}

.v-chip.bg-primary {
  background-image: var(--lg-gloss);
  box-shadow: var(--lg-rim-bright);
}

/* --- Fields: a well of glass, rimmed in the accent while typing --- */
.v-field:is(.v-field--variant-solo-filled, .v-field--variant-solo, .v-field--variant-filled) {
  background: var(--lg-sheen), var(--lg-fill);
  box-shadow: var(--lg-rim), var(--lg-drop-sm);
  backdrop-filter: var(--lg-blur) var(--lens,);
}

.v-field--focused:is(.v-field--variant-solo-filled, .v-field--variant-solo, .v-field--variant-filled) {
  box-shadow: var(--lg-rim-bright), 0 0 0 2px color-mix(in srgb, rgb(var(--v-theme-primary)) 45%, transparent), var(--lg-drop-sm);
}

/* A dropdown's arrow flips over with the same spring as everything else. */
.v-select__menu-icon {
  transition: transform 0.45s var(--lg-spring);
}

/* An outlined field keeps its outline (the label sits in a gap cut in it) and
   gains the glass under it. The corner lives on the outline's first piece,
   which has to be wider than the radius or the curve is clipped flat. */
.v-field--variant-outlined {
  border-radius: 14px;
  background: var(--lg-sheen), color-mix(in srgb, rgb(var(--v-theme-surface)) 18%, transparent);
}

.v-field--variant-outlined .v-field__outline__start {
  flex-basis: 16px;
}

.v-field--variant-outlined.v-field--focused .v-field__outline {
  color: rgb(var(--v-theme-primary));
}

/* A profile's colour is a drop of it; a picture is left as it is. */
.v-avatar:not(:has(img)) {
  background-image: var(--lg-drop-gloss), var(--lg-gloss);
  box-shadow: var(--lg-rim-bright);
}

/* An alert keeps the tint that says what kind it is, and is glass over it. */
.v-alert {
  border-radius: 20px;
  background-image: var(--lg-sheen);
  box-shadow: var(--lg-rim);
}

.v-expansion-panel {
  background: var(--lg-sheen), var(--lg-fill);
  box-shadow: var(--lg-rim);
}

.v-expansion-panel__shadow {
  display: none;
}

/* --- Switches: iOS 26's. A wider groove, a white capsule that springs across,
   and while it is held the capsule swells into a clear lens over the track --- */
.v-switch--inset .v-switch__track {
  min-width: 58px;
  height: 30px;
  padding: 0;
  border: 0;
  opacity: 1;
  background-color: color-mix(in srgb, rgb(var(--v-theme-on-surface)) 16%, transparent);
  background-image: linear-gradient(180deg, rgb(0 0 0 / 0.14), rgb(255 255 255 / 0.04));
  box-shadow: inset 0 1px 3px rgb(0 0 0 / 0.28), inset 0 0 0 1px rgb(255 255 255 / 0.08);
  transition: background-color 0.3s ease, box-shadow 0.3s ease;
}

.v-switch--inset .v-selection-control--dirty .v-switch__track {
  background-color: rgb(var(--v-theme-primary));
  background-image: var(--lg-gloss);
  box-shadow: var(--lg-rim-bright);
}

/* The thumb's colour is an inline style Vuetify writes, so it takes the one
   thing that outranks one. */
.v-switch--inset .v-switch__thumb {
  width: 36px;
  height: 26px;
  border-radius: 999px;
  background-color: #fff !important;
  background-image: linear-gradient(180deg, #fff, #ececf2);
  box-shadow: 0 2px 6px rgb(0 0 0 / 0.28), 0 0 0 0.5px rgb(0 0 0 / 0.08);
  transform: none;
  transition: transform 0.4s var(--lg-spring), background 0.25s ease, box-shadow 0.25s ease;
}

.v-switch--inset .v-switch__thumb .v-icon {
  color: rgb(var(--v-theme-primary));
}

/* The thumb's travel: 2px in from either end of a 58px groove. Vuetify sets it
   per state and per direction, so all four are said again here. */
.v-switch--inset .v-selection-control__input {
  transform: translateX(-9px);
  transition: transform 0.5s var(--lg-spring);
}

.v-switch--inset .v-selection-control--dirty .v-selection-control__input {
  transform: translateX(9px);
}

:is(.v-locale--is-rtl.v-switch--inset, .v-locale--is-rtl .v-switch--inset) .v-selection-control__input {
  transform: translateX(9px);
}

:is(.v-locale--is-rtl.v-switch--inset, .v-locale--is-rtl .v-switch--inset) .v-selection-control--dirty .v-selection-control__input {
  transform: translateX(-9px);
}

.v-switch--inset .v-selection-control__input::before {
  display: none;
}

.v-switch--inset .v-selection-control__input:active .v-switch__thumb {
  transform: scale(1.32, 1.2);
  background-color: rgb(255 255 255 / 0.12) !important;
  background-image: var(--lg-drop-gloss);
  box-shadow: var(--lg-rim-bright), 0 4px 14px rgb(0 0 0 / 0.22);
  backdrop-filter: blur(1px) saturate(170%) var(--lens,);
}

.v-switch--inset .v-selection-control--focus-visible .v-switch__track {
  box-shadow: var(--lg-rim), 0 0 0 3px color-mix(in srgb, rgb(var(--v-theme-primary)) 55%, transparent);
}

.v-switch--inset .v-selection-control--disabled .v-switch__track {
  opacity: 0.4;
}

.v-switch--inset .v-selection-control--disabled .v-switch__thumb {
  box-shadow: none;
}

/* --- Sliders: iOS 26's. A thin groove filled to the value, no gaps cut round
   the handle, and a white capsule that swells into a clear lens while it is
   dragged. The hue spectrum is its own picture and keeps MD3's pieces --- */
.v-slider-thumb__surface {
  background: linear-gradient(180deg, #fff, #e6e6ee);
  color: rgb(var(--v-theme-primary));
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.3), inset 0 -1px 1px rgb(0 0 0 / 0.08);
}

.v-slider--variant-pill:not(.spectrum) .v-slider-track {
  --v-slider-pill-idle-clearance: 0px;
  --v-slider-pill-active-clearance: 0px;
  --v-slider-pill-center-clearance: 0px;
  height: 6px !important;
  border-radius: 999px;
}

.v-slider--variant-pill:not(.spectrum) :is(.v-slider-track__background, .v-slider-track__fill) {
  border-radius: 999px;
  mask: none !important;
}

.v-slider--variant-pill:not(.spectrum) .v-slider-track__stop {
  display: none;
}

.v-slider--variant-pill:not(.spectrum) .v-slider-thumb {
  --v-slider-pill-thumb-width: 34px;
}

.v-slider--variant-pill:not(.spectrum) .v-slider-thumb__surface {
  height: 22px;
  border-radius: 999px;
  background: var(--lg-drop-gloss), linear-gradient(180deg, #fff, #ececf2);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.28), 0 0 0 0.5px rgb(0 0 0 / 0.08);
  transition: transform 0.4s var(--lg-spring), background-color 0.25s, box-shadow 0.25s;
}

.v-slider--variant-pill:not(.spectrum) .v-slider-thumb--pressed .v-slider-thumb__surface {
  transform: scale(1.35, 1.25);
  background: var(--lg-drop-gloss), rgb(255 255 255 / 0.12);
  box-shadow: var(--lg-rim-bright);
  backdrop-filter: blur(1px) saturate(170%) var(--lens,);
}`,
  },
]

/** FNV-1a: enough to tell the block the app wrote from one somebody edited. */
function hash(text: string) {
  let h = 0x811C9DC5
  for (let i = 0; i < text.length; i++)
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(36)
}

// The opening marker carries a hash of the text it was written with, so a
// block nobody has touched can be told apart from one somebody has.
const start = (preset: CssPreset) => `/* ventic:${preset.id} #${hash(preset.css)} */`
const opening = (id: string) => new RegExp(`/\\* ventic:${id}(?: #(\\w+))? \\*/`)
const end = (id: string) => `/* end ventic:${id} */`
const block = (preset: CssPreset) => `${start(preset)}\n${preset.css}\n${end(preset.id)}`

export function hasPreset(css: string, id: string) {
  return opening(id).test(css)
}

/** The `lens` or `glint` selectors of every preset in the box, as one list. */
export function presetTargets(css: string, kind: 'lens' | 'glint') {
  return CSS_PRESETS.filter(p => p[kind] && hasPreset(css, p.id)).map(p => p[kind]).join(',')
}

/** The box's text with the preset added at the end, or its block taken out. */
export function withPreset(css: string, preset: CssPreset, on: boolean) {
  const at = css.search(opening(preset.id))
  const to = css.indexOf(end(preset.id))
  if (!on)
    return at < 0 || to < 0 ? css : `${css.slice(0, at).trimEnd()}\n${css.slice(to + end(preset.id).length).trimStart()}`.trim()
  if (at >= 0)
    return css
  return `${css.trimEnd()}${css.trim() ? '\n\n' : ''}${block(preset)}\n`
}

/**
 * The box as it should apply: a preset block still exactly as the app wrote it
 * is read as the preset this build ships, so it improves with the app instead
 * of staying whatever it was the day it was switched on — which also left two
 * installs on two different versions of it. An edited block is the user's and
 * stays as it is. Done on reading rather than saved, because a synced box
 * written back by two builds would be rewritten by each in turn.
 */
export function currentCss(css: string) {
  for (const preset of CSS_PRESETS) {
    const at = css.search(opening(preset.id))
    const to = css.indexOf(end(preset.id), at)
    if (at < 0 || to < 0)
      continue
    const [marker, written] = css.slice(at).match(opening(preset.id))!
    const body = css.slice(at + marker.length, to).replace(/^\n/, '').replace(/\n$/, '')
    if (written === hash(body))
      css = css.slice(0, at) + block(preset) + css.slice(to + end(preset.id).length)
  }
  return css
}

/**
 * How many top-level rules the browser threw away: it parses what it can and
 * drops the rest without a word, so a typo otherwise looks like a rule that
 * "does nothing". Counted against the blocks the text opens at the top level.
 */
export function droppedRules(css: string) {
  if (typeof CSSStyleSheet === 'undefined')
    return 0
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
  let depth = 0
  let blocks = 0
  for (const c of plain) {
    if (c === '{' && depth++ === 0)
      blocks++
    else if (c === '}')
      depth = Math.max(0, depth - 1)
  }
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(css)
  return Math.max(0, blocks - sheet.cssRules.length)
}
