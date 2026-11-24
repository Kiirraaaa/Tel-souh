# Apple-native feel: design reference for Où Prier (React Native / Expo, iOS 26–27)

Researched 2026-11-24. Sources were fetched from developer.apple.com: HIG JSON, documentation JSON, and WWDC transcripts. Raw copies are in `dl-apple/`.

**Provenance tags used throughout**
- **[A: page]**: stated by Apple. "HIG/x" means `developer.apple.com/design/human-interface-guidelines/x`. "Doc/x" means `developer.apple.com/documentation/x`. "WWDCyy-n" is a session transcript (WWDC18-803 Designing Fluid Interfaces, WWDC23-10158 Animate with springs, WWDC25-219 Meet Liquid Glass, WWDC25-356 Get to know the new design system, WWDC25-284 Build a UIKit app with the new design).
- **[B: source]**: a widely documented system value or library behaviour from a third party, which is named.
- **[C]**: my own estimate or observation from memory. Verify these on a device running iOS 26/27 before treating them as specs.

The HIG pages were last updated between Sep 2025 and Jun 2026. The layout page has a "September 9, 2026" entry, so the HIG text reflects iOS 26/27. I found no Apple statement of any iOS 27-specific metric change. Third-party WWDC26 coverage (Neowin, TweakTown, Cult of Mac) says iOS 27 adds a **user slider for Liquid Glass opacity, from clear to fully opaque**. Apps must therefore stay legible at both extremes, and system components handle this automatically.

---

## 1. What makes Apple apps feel smooth: 12 engineering principles

| # | Principle | Apple's words / source | How to honour it in RN/Expo |
|---|---|---|---|
| 1 | **Zero-latency response** | "People are really, really sensitive to latency… If you introduce any amount of lag, things… fall off a cliff" [A: WWDC18-803] | Drive every gesture-linked visual on the UI thread with `react-native-gesture-handler` and Reanimated worklets. Never round-trip to JS state during a drag. Give press feedback on touch-down (`onPressIn`), not on release. |
| 2 | **Always interruptible and redirectable** | "Allow for constant redirection and interruption"; "Let people cancel motion… don't make people wait for an animation to complete" [A: WWDC18-803; HIG/motion]. In iOS 26 the push transition is interruptible: "I can immediately swipe back" [A: WWDC25-284] | Animate with springs that retarget from the current value and velocity (Reanimated `withSpring`). Never block input with `pointerEvents="none"` or an "isAnimating" flag. Use native-stack (`react-native-screens`) so push/pop is the real UIKit transition. |
| 3 | **Velocity hand-off** | Springs preserve velocity: "each animation will be replaced by their successor, preserving velocity" [A: Doc/swiftui/animation/spring(response:dampingFraction:blendDuration:)]. A curve "has no way to represent an initial velocity" [A: WWDC23-10158] | On gesture end, pass `velocity: e.velocityY` into `withSpring`. Pick the snap target from the **projected** position (principle 4), not the release position. |
| 4 | **Momentum projection** | Project with the scroll deceleration rate to find where a thrown object "would go", then snap to the nearest target from there [A: WWDC18-803]. Apple's sample code uses `project(v) = (v/1000) · r / (1 − r)` with `r = UIScrollView.DecelerationRate.normal = 0.998` and v in pt/s [B: WWDC18 sample code as reproduced by Nathan Gitter "Building Fluid Interfaces"] | Sheet snapping: `target = nearestDetent(y + project(vy))`. Example: at 1500 pt/s the projection is about 748 pt. |
| 5 | **Springs, not duration curves** | SwiftUI's default animation has been a spring since iOS 17 [A: Doc/swiftui/animation/default]. Apple adopts duration+bounce springs "universally across Apple's design and engineering" [A: WWDC23-10158] | Ban `Easing.linear` and `Easing.inOut` for UI movement. Use the spring presets in §6. Fades and colour changes may use short timing curves. |
| 6 | **Bounce only when the gesture had momentum** | "Start with 100% damping"; "if the gesture that's driving the motion itself has momentum… reward that momentum with a little bit of overshoot". Example: Now Playing dismiss uses 80% damping [A: WWDC18-803]. Stay below about 0.4 bounce [A: WWDC23-10158] | Taps and programmatic changes use bounce 0. Flings use bounce 0.1–0.2 (damping ratio 0.8–0.9). |
| 7 | **1:1 tracking, keep the grab point** | Touch and object "move as one thing… never use the center of the image as the dragging point". Gesture hysteresis "is usually 10 points in iOS" [A: WWDC18-803] | Apply translation deltas, not absolute finger positions. Use `activeOffsetY([-10,10])` / `failOffsetX` so drags start after 10 pt and the axis is decided then. |
| 8 | **Rubber-banding at boundaries** | "Softly indicating boundaries… gradually and softly letting you know that there's nothing there" [A: WWDC18-803] | Past the min/max detent, apply resistance, e.g. `offset = d·0.55·L/(L + 0.55·|d|)` with L = 120 pt [C], then spring back. |
| 9 | **Content under translucent chrome** | Controls live in a Liquid Glass layer "that floats above the content layer"; "extend [full-screen content] underneath sidebars, toolbars, and tab bars" [A: HIG/materials, HIG/layout] | The map and lists run edge to edge under status bar, header and tab bar. Pad with `contentInset` / safe-area insets rather than shrinking the scroll view. Never put an opaque coloured bar on top. |
| 10 | **Haptics confirm, never decorate** | "Build a clear, causal relationship between each haptic and the action"; "avoid overusing haptics" [A: HIG/playing-haptics] | Follow the haptic map in §7, with at most one haptic per user action. |
| 11 | **Show something immediately** | "Launch instantly"; launch screen "nearly identical to the first screen"; "Show something as soon as possible" with placeholders [A: HIG/launching, HIG/loading] | Make the Expo splash match the map screen's first frame (no logo screen). Render cached places instantly and refresh in the background. Restore the last tab and map region on relaunch [A: HIG/launching, "Restore the previous state"]. |
| 12 | **System components first** | "Standard components… pick up the appearance and behavior of this material automatically" [A: HIG/materials]; "Where possible, use the system views and controls" [A: WWDC25-284] | Prefer native-backed components: native stack, native tabs, native form-sheet, `@expo/ui` / SwiftUI-backed pickers, switches and menus, `expo-glass-effect`, iOS `PlatformColor`. Custom-draw only the map overlays. |

---

## 2. Typography

**System font only.** SF Pro is the iOS system font [A: HIG/typography]. In RN, `fontFamily` unset or `'System'` gives SF with automatic optical sizing and tracking. Do **not** add `letterSpacing` to system text, because the font applies the tracking table itself [A: HIG/typography, "In a running app, the system font dynamically adjusts tracking"]. Default size is 17 pt and the minimum is 11 pt [A: HIG/typography]. Avoid Ultralight, Thin and Light weights [A].

### iOS text styles at the default "Large" size [A: HIG/typography → Specifications]

| Style | Weight | Size (pt) | Leading (pt) | Emphasized | Tracking at that size* | Use in Où Prier |
|---|---|---|---|---|---|---|
| Large Title | Regular | 34 | 41 | Bold | +0.40 | Tab root titles ("Prières", "Réglages"). Large titles are effectively always shown bold in nav bars [C] |
| Title 1 | Regular | 28 | 34 | Bold | +0.38 | Place name on the detail page; next-prayer hero |
| Title 2 | Regular | 22 | 28 | Bold | −0.26 | Place card title in the map sheet |
| Title 3 | Regular | 20 | 25 | Semibold | −0.45 | Section heroes, welcome headings |
| Headline | Semibold | 17 | 22 | Semibold | −0.43 | List row titles that need emphasis; button labels |
| Body | Regular | 17 | 22 | Semibold | −0.43 | Row titles, form fields, paragraphs |
| Callout | Regular | 16 | 21 | Semibold | −0.31 | Secondary text inside cards |
| Subhead | Regular | 15 | 20 | Semibold | −0.23 | Row subtitles (address, distance), search field text in compact UI [C] |
| Footnote | Regular | 13 | 18 | Semibold | −0.08 | Section footers and headers, metadata |
| Caption 1 | Regular | 12 | 16 | Semibold | 0 | Badges, map callouts |
| Caption 2 | Regular | 11 | 13 | Semibold | +0.06 | Tab labels (system), tiny legends |

\*Tracking comes from Apple's SF Pro tracking table [A: HIG/typography → Tracking values]. It is listed only for mock-ups; the running system applies it automatically.

Reference values at **xxxLarge** (largest non-accessibility size): Body 23/29, Large Title 40/48. At **AX5**: Body 53/62, Large Title 60/70, Caption 2 40/48 [A]. Large text styles therefore grow far less than body text (34→60 = ×1.76 against 17→53 = ×3.1). RN's uniform `fontScale` multiplication exaggerates titles, so cap them with `maxFontSizeMultiplier` (≈1.5 for titles, none for body) [C].

**Dynamic Type rules** [A: HIG/typography]
- Layout must adapt to all sizes. At accessibility sizes, switch horizontal rows to stacked layouts (text above the trailing value).
- Minimise truncation and let labels wrap (`numberOfLines` unset).
- Scale meaningful icons with text. SF Symbols do this automatically.
- Keep hierarchy and primary elements at top. Not everything must grow: "people… don't expect the tab titles to increase in size".
- RN: keep `allowFontScaling` at its default (true). Test at AX5.

**Tabular numbers.** Use for prayer times, countdowns, distances that update, and the compass heading: `fontVariant: ['tabular-nums']` in RN, which maps to the SF monospaced-digit feature [B: RN Text docs]. Without it, digits jiggle as they change.

**Rounded design.** "Rounded variants you can use to coordinate text with the appearance of soft or rounded UI elements, or to provide an alternative typographic voice" [A: HIG/typography]. Apple uses SF Rounded in Clock and Fitness numerals and in Reminders list titles [C]. For Où Prier, use it only for the big prayer-time numerals and the compass degree readout: RN iOS `fontFamily: 'ui-rounded'` [B: RN docs, system font families]. Never use rounded for body text.

**iOS 26 typographic shift.** "Typography… now bolder and left-aligned to improve readability in key moments like alerts and onboarding" [A: WWDC25-356]. Welcome-screen text should be leading-aligned and bold, not centred paragraphs.

---

## 3. Layout

| Item | Value | Source |
|---|---|---|
| Minimum hit target | **44×44 pt** default; 28×28 pt absolute minimum | [A: HIG/accessibility, HIG/buttons] |
| Spacing around controls | ≈12 pt around bezeled elements, ≈24 pt around borderless ones | [A: HIG/accessibility] |
| Side margin (layout margin), iPhone portrait | 16 pt; 20 pt on Plus/Pro Max widths | [B: UIKit `systemMinimumLayoutMargins` behaviour; widely documented] |
| Inset-grouped list side inset | Same as layout margin (16/20) | [B] |
| Plain list row min height | 44 pt (single line, Body); ≈60 pt with subtitle | [B: UITableView default 44; C for subtitle] |
| Settings-style row icon tile | ≈29–30 pt square, continuous corners ≈7 pt, white glyph on a solid colour tile, 16 pt from cell edge, text starts ≈16 pt after tile | [C, from iOS Settings] |
| Separator | Hairline (`StyleSheet.hairlineWidth`), inset to start where text starts (after the icon), full width only after the last row (none on inset-grouped cards) | [C] |
| Section spacing (inset grouped) | ≈35 pt between groups when there is no header; header text sits ≈6–8 pt above the card | [C] |
| Navigation bar | 44 pt standard; +52 pt for large title (≈96 pt total) | [B: UIKit defaults, widely documented] |
| Safe areas | Top 47–62 pt depending on Dynamic Island device; bottom home indicator 34 pt. Always read them from `react-native-safe-area-context`, never hard-code | [A: HIG/layout says "respect safe areas"; B: values] |
| Logo/legal on a map | Keep Apple logo + "Legal" visible: 7 pt side padding, 10 pt above/below, placed 10 pt above the **lowest resting position** of a bottom card | [A: HIG/maps] |
| Side-by-side controls | No more than 3 glyph buttons or 2 text buttons in a row | [A: HIG/layout (watchOS section, generally applicable)] |
| Toolbar title | Under 15 characters | [A: HIG/toolbars] |
| Max toolbar groups | ≈3 | [A: HIG/toolbars] |

**Spacing rhythm** [C]: use multiples of 4. Common steps are 4, 8, 12, 16, 20, 24, 32. Inner card padding is 16. The gap between a title and its subtitle is 2–4.

**Concentricity (iOS 26+)** [A: WWDC25-356]: "We use three shape types… **fixed** shapes have a constant corner radius. **Capsules** use a radius that's half the height of the container. And **concentric** shapes calculate their radius by subtracting padding from the parent's."
- Formula: `childRadius = parentRadius − padding`, clamped ≥ 0. Example: a 26 pt card with 10 pt padding contains a 16 pt inner element.
- Toolbar and standard components "have corner radii that are concentric with bar corners. If you need to create a custom component, ensure that its corner radius is also concentric" [A: HIG/toolbars].
- Capsules appear in "sliders and switches… bars, buttons, and the rounded corners of grouped table views" [A: WWDC25-356]. In iOS 26 the default glass shape is a capsule [A: Doc/swiftui/view/glassEffect(_:in:)].

**Corner radii to use** (none are published by Apple as numbers):

| Element | Radius | Source |
|---|---|---|
| Buttons, chips, search field, segmented control, floating map buttons | **Capsule** (height/2) | [A: WWDC25-356 / glassEffect default] |
| Inset-grouped list card (iOS 26) | ≈24–26 pt (was 10 pt on iOS 13–18) | [C] |
| Content cards (Weather-style) | ≈20–24 pt | [C] |
| Floating sheet at small/medium detent | Concentric with the display corner: display radius (≈55–62 pt on recent iPhones [B: device teardown/ScreenCorners write-ups]) minus the inset gap (≈8 pt) | [C] |
| Sheet at large detent | Top corners ≈ display corner radius; it touches the screen edges | [C] |
| Small thumbnails | 8–12 pt | [C] |

**Continuous corner curve.** Apple's shapes use the "squircle" continuous curve. In RN use `borderCurve: 'continuous'` together with `borderRadius` on every rounded view (iOS only, RN ≥ 0.71) [B: RN View style docs]. This is a cheap, high-impact change.

---

## 4. Colour

**Rules** [A: HIG/color, HIG/dark-mode, HIG/accessibility]
- Use **semantic (dynamic) system colours**. "Avoid hard-coding system color values"; values "may fluctuate from release to release". In RN on iOS use `PlatformColor('label')`, `PlatformColor('secondarySystemGroupedBackground')` and so on. These automatically handle dark mode, Increase Contrast, and elevated backgrounds in sheets. Define custom colours with `DynamicColorIOS({light, dark, highContrastLight, highContrastDark})`. The hex values below are fallbacks for Android/web and for mock-ups only.
- Don't repurpose semantics, e.g. "don't use the separator color as a text color".
- Use one tint. "Avoid using the same color to mean different things": if green means "tappable", don't use green for non-interactive text. On Liquid Glass, "apply color sparingly… To emphasize primary actions, apply color to the background rather than to symbols or text", i.e. use a prominent button, and "Refrain from adding color to the background of multiple controls".
- Toolbars and tab bars default to monochrome glyphs, with colour only on the selected tab and the one primary action.
- Use system backgrounds for elevated surfaces. In dark mode, sheets switch from base to **elevated** colours automatically [A: HIG/dark-mode]. This only works with semantic colours.
- Don't rely on colour alone, e.g. marker state also needs a glyph or shape change [A: HIG/color].
- **Contrast** [A: HIG/accessibility]: text up to 17 pt needs ≥ **4.5:1**; text ≥ 18 pt or bold needs ≥ **3:1**. For custom fg/bg pairs "strive for… 7:1, especially in small text" [A: HIG/dark-mode]. If the default palette can't meet this, provide a higher-contrast scheme under Increase Contrast.

### Accent colours: Apple's current values (iOS 26+, updated Jun 2025) [A: HIG/color → Specifications]

| Name | Light | Dark | Inc. contrast light | Inc. contrast dark |
|---|---|---|---|---|
| systemRed | rgb(255,56,60) `#FF383C` | rgb(255,66,69) `#FF4245` | rgb(233,21,45) | rgb(255,97,101) |
| systemOrange | rgb(255,141,40) `#FF8D28` | rgb(255,146,48) `#FF9230` | rgb(197,83,0) | rgb(255,160,86) |
| systemYellow | rgb(255,204,0) `#FFCC00` | rgb(255,214,0) `#FFD600` | rgb(161,106,0) | rgb(254,223,67) |
| systemGreen | rgb(52,199,89) `#34C759` | rgb(48,209,88) `#30D158` | rgb(0,137,50) | rgb(74,217,104) |
| systemMint | rgb(0,200,179) | rgb(0,218,195) | rgb(0,133,117) | rgb(84,223,203) |
| systemTeal | rgb(0,195,208) | rgb(0,210,224) | rgb(0,129,152) | rgb(59,221,236) |
| systemBlue | rgb(0,136,255) `#0088FF` | rgb(0,145,255) `#0091FF` | rgb(30,110,244) | rgb(92,184,255) |
| systemIndigo | rgb(97,85,245) | rgb(109,124,255) | rgb(86,74,222) | rgb(167,170,255) |

Note: `#007AFF` (classic iOS blue) is outdated on iOS 26.

### System grays (UIKit) [A: HIG/color]

| | Light | Dark | IC light | IC dark |
|---|---|---|---|---|
| systemGray | `#8E8E93` | `#8E8E93` | `#6C6C70` | `#AEAEB2` |
| systemGray2 | `#AEAEB2` | `#636366` | `#8E8E93` | `#7C7C80` |
| systemGray3 | `#C7C7CC` | `#48484A` | `#AEAEB2` | `#545456` |
| systemGray4 | `#D1D1D6` | `#3A3A3C` | `#BCBCC0` | `#444446` |
| systemGray5 | `#E5E5EA` | `#2C2C2E` | `#D8D8DC` | `#363638` |
| systemGray6 | `#F2F2F7` | `#1C1C1E` | `#EBEBF0` | `#242426` |

### Semantic UI colours: fallback values [B: iOS 13–18 values as tabulated by Noah Gilmore's "iOS 13 dynamic system colors" and Apple Design Resources; not republished on the HIG; may differ slightly on iOS 26]

| Name | Light | Dark |
|---|---|---|
| label | `#000000` | `#FFFFFF` |
| secondaryLabel | rgba(60,60,67,0.60) | rgba(235,235,245,0.60) |
| tertiaryLabel (= placeholderText) | rgba(60,60,67,0.30) | rgba(235,235,245,0.30) |
| quaternaryLabel | rgba(60,60,67,0.18) | rgba(235,235,245,0.16) |
| systemBackground | `#FFFFFF` | `#000000` (elevated `#1C1C1E`) |
| secondarySystemBackground | `#F2F2F7` | `#1C1C1E` (elevated `#2C2C2E`) |
| tertiarySystemBackground | `#FFFFFF` | `#2C2C2E` (elevated `#3A3A3C`) |
| systemGroupedBackground | `#F2F2F7` | `#000000` (elevated `#1C1C1E`) |
| secondarySystemGroupedBackground | `#FFFFFF` | `#1C1C1E` (elevated `#2C2C2E`) |
| tertiarySystemGroupedBackground | `#F2F2F7` | `#2C2C2E` |
| separator | rgba(60,60,67,0.29) | rgba(84,84,88,0.60) |
| opaqueSeparator | `#C6C6C8` | `#38383A` |
| systemFill | rgba(120,120,128,0.20) | rgba(120,120,128,0.36) |
| secondarySystemFill | rgba(120,120,128,0.16) | rgba(120,120,128,0.32) |
| tertiarySystemFill | rgba(118,118,128,0.12) | rgba(118,118,128,0.24) |
| quaternarySystemFill | rgba(116,116,128,0.08) | rgba(118,118,128,0.18) |

Usage [A: HIG/color]: use the grouped set (systemGrouped…, secondarySystemGrouped…) for Settings-like screens, and the system set elsewhere. Primary is the screen, secondary is the grouping, tertiary is a group within a group. Fills are for thin control backgrounds (chip at rest = tertiarySystemFill, search field = tertiarySystemFill [C]).

**Brand green as the app accent** [A: HIG/color, Liquid Glass color]: "in apps with primarily monochromatic content… choosing your brand color as the app accent color can be an effective way" to express brand. A map is colourful, so tab bar and floating controls stay monochrome, and green is reserved for: the selected tab, the single prominent action per screen ("Itinéraire", "Enregistrer"), the selected marker and chip, and switches if desired (default switch green "tends to work well") [A: HIG/toggles]. Supply 4 variants (light, dark, IC light, IC dark) via `DynamicColorIOS`. The dark variant must be lighter or more saturated so white-on-green and green-on-black both reach ≥ 4.5:1. A deep green like `#0B6B3A` fails on black, so use something like `#34C77B`-ish in dark [C, check with a contrast tool].

---

## 5. Materials and Liquid Glass

**What it is** [A: HIG/materials, WWDC25-219]
- Liquid Glass is a dynamic material forming "a distinct functional layer for controls and navigation elements — like tab bars and sidebars — that floats above the content layer".
- It lenses and blurs what's behind it and adapts tint and shadow to the content beneath.
- Small elements (tab bars, toolbars) "flip from light to dark based on the background". Larger glass is more opaque and smaller glass is clearer [A: WWDC25-284].
- It morphs between control sets when state changes, and menus "pop open" from the tapped control [A: WWDC25-219].
- Two variants:
  - **regular**: blurs and adjusts luminosity. Used by most system components, and by anything with a lot of text.
  - **clear**: highly translucent, only "over visually rich backgrounds" (photos, video). Add a 35% dark dimming layer if the underlying content is bright [A: HIG/materials].

**Where to use it** [A]
- Tab bar, toolbars and nav-bar buttons, sheets ("Sheets have an updated design… remove any custom backgrounds" [A: WWDC25-284]), menus, alerts, popovers, and **floating custom controls over a map**: "Maps uses Liquid Glass for custom buttons that are floating above the map… a great candidate" [A: WWDC25-284].

**Where NOT to use it** [A: HIG/materials]
- "Don't use Liquid Glass in the content layer". Cards, list rows and app backgrounds use standard materials or solid semantic colours. The exception is transient control states (a slider or toggle thumb while it is being dragged).
- "Use Liquid Glass effects sparingly… Limit these effects to the most important functional elements."
- No glass on glass: "when the sheet expands, Maps removes the buttons. This prevents glass elements from overlapping other glass elements" [A: WWDC25-284].
- Don't set custom bar backgrounds or tints: "Using UIBarAppearance or backgroundColor interferes with the glass appearance" [A: WWDC25-284]. "Reduce the use of toolbar backgrounds and tinted controls" [A: HIG/toolbars].

**Standard materials** (content layer, iOS): ultraThin, thin, regular (default), thick. Use vibrant label and fill colours on them, and avoid quaternary on thin or ultraThin [A: HIG/materials]. In Expo, `expo-blur` `BlurView` with `tint="systemThinMaterial"` etc. [B: Expo docs].

**Scroll edge effect** (replaces bar hairlines and opaque bar backgrounds) [A: HIG/scroll-views, WWDC25-356]
- "Only use a scroll edge effect when a scroll view is behind floating interface elements… not decorative. They don't block or darken like overlays."
- Soft is the default on iOS. Hard is for dense UIs or pinned headers. Use one per view and don't mix them.
- In RN, native-stack headers in iOS 26 provide it when the header is transparent. For custom floating headers, use a gradient-masked `BlurView` that fades over ≈20–40 pt [C].

**Reduce Transparency / iOS 27 opacity slider**
- System glass automatically becomes frosted or opaque under Reduce Transparency, Increase Contrast, or the user's preferred Liquid Glass look [A: HIG/materials].
- For custom blur or glass: if `AccessibilityInfo.isReduceTransparencyEnabled()` is true, render a solid `secondarySystemBackground` (or `systemBackground` for floating buttons) with a hairline `separator` border instead of blur [C, following A: Doc/uikit/uiaccessibility/isreducetransparencyenabled].
- Increase Contrast: add a 1 pt `separator`-coloured border to floating controls [C].

**Floating controls over a map** [A: HIG/maps]
- "Make sure there's enough contrast between custom controls and the map… Consider using a thin stroke or light drop shadow."
- Glass circle or capsule, ≥ 44 pt, grouped in one vertical glass capsule when related (location + map mode). Hide them when the sheet reaches the large detent.
- RN implementation: `expo-glass-effect` `GlassView` (native `UIGlassEffect` on iOS 26+; falls back to a plain view below 26) [B: Expo SDK 54+ docs]. Fall back to `BlurView` + shadow `{opacity 0.12, radius 8, y 2}` [C].

---

## 6. Motion

### Apple's spring APIs and defaults [A: Doc/swiftui/…]

| API | Parameters | Meaning |
|---|---|---|
| `Animation.default` (iOS 17+) | spring response 0.55, dampingFraction 1.0, blend 0 | Critically damped, ≈0.55 s |
| `.spring()` | response 0.5, dampingFraction 0.825 | Slight overshoot |
| `.spring(duration:bounce:)` | duration 0.5, bounce 0.0 defaults | Duration is *perceptual* ("approximately equal to the settling duration") |
| `.smooth` | duration 0.5, base bounce **0** | No bounce |
| `.snappy` | duration 0.5, base bounce **0.15** | "small amount of bounce… more snappy" |
| `.bouncy` | duration 0.5, base bounce **0.3** | "higher amount of bounce" |
| `.interactiveSpring` | response 0.15, dampingFraction 0.86, blendDuration 0.25 | For finger-driven animation |

Bounce guidance [A: WWDC23-10158]:
- 0 is the default and most versatile.
- About 0.15 "doesn't feel very bouncy yet, but… more brisk".
- 0.3 is noticeably bouncy.
- Avoid > 0.4 for UI.
- Bounce < 0 is overdamped ("flattened").

### Conversion formulas (mass m, usually 1) [A: Doc/swiftui/spring examples, verified numerically]
- From (duration d, bounce b ≥ 0): `stiffness k = (2π/d)²·m`, `damping c = 4π·(1−b)·m/d`.
  - Apple's check: d 0.5, b 0.3 gives (m 1, k 157.9, c 17.6) [A: Doc/swiftui/spring].
- For b < 0: `c = 4π·m / (d·(1+b))` [B: WWDC23-10158 formulas as commonly reproduced].
- From (response r, dampingFraction ζ): `k = (2π/r)²·m`, `c = 4π·ζ·m/r`. Equivalently `bounce = 1 − ζ` and `duration = response`.
- Reverse: `d = 2π·√(m/k)`, `ζ = c / (2√(k·m))`. Apple's check: k 100, c 10 gives d 0.63, bounce 0.5 [A].
- UIKit `usingSpringWithDamping` takes a damping *ratio* (1 means no oscillation). Its `initialSpringVelocity` is in units of total distance per second: e.g. 100 pt/s over a 200 pt move = 0.5 [A: Doc/uikit/uiview/animate(...)]. Reanimated's `velocity` is in px/s instead, so pass the gesture velocity directly.

### Ready-to-use presets for Reanimated `withSpring(target, {mass, stiffness, damping, velocity})`

| Preset | Equivalent | mass | stiffness | damping | Use |
|---|---|---|---|---|---|
| **micro** | duration 0.30, bounce 0 | 1 | 438.6 | 41.9 | Chip selection, toggle-like state, press-scale return, marker deselect [C choice] |
| **smooth** | `.smooth` (0.5, 0) | 1 | 157.9 | 25.1 | Default for programmatic changes: layout, cards appearing, list insert [A values] |
| **snappy** | `.snappy` (0.5, 0.15) | 1 | 157.9 | 21.4 | Marker selection grow, segmented thumb, button pop [A values] |
| **sheet** | duration 0.45, bounce 0 | 1 | 195.0 | 27.9 | Sheet detent change from a tap or programmatic call; push-like transitions [C choice] |
| **sheet-fling** | duration 0.45, bounce 0.12 | 1 | 195.0 | 24.6 | Sheet released with momentum (\|v\| > 500 pt/s) [C choice per A: WWDC18 "reward momentum"] |
| **interactive** | `.interactiveSpring` (0.15, 0.86) | 1 | 1754.6 | 72.0 | Following a finger with slight smoothing (e.g. compass dial easing to the heading sensor) [A values] |
| bouncy (rare) | `.bouncy` (0.5, 0.3) | 1 | 157.9 | 17.6 | Celebratory "I prayed here" check only [A values] |

Reference: the iOS-native feel used by `@gorhom/bottom-sheet` on iOS is `{damping 500, stiffness 1000, mass 3, overshootClamping true, restDisplacementThreshold 10, restSpeedThreshold 10}`, a heavily overdamped, clamped spring [B: @gorhom/bottom-sheet source constants].

### Typical durations [C unless noted]

| Moment | Duration |
|---|---|
| Sheet present / detent change | ≈0.4–0.5 s perceptual. Native `UISheetPresentationController` is the reference, so use it when possible |
| Navigation push/pop | ≈0.35–0.5 s, native and interruptible in iOS 26 [A: WWDC25-284 says interruptible; duration is C] |
| Small state change (chip, toggle, icon swap) | 0.2–0.3 s |
| Fade / crossfade | 0.15–0.25 s, ease-out |
| Press-down scale | Immediate on touch-down, to 0.96–0.97, spring back with **micro** |
| Never | Animation > 0.6 s for anything users trigger repeatedly. "Avoid adding motion to UI interactions that occur frequently" [A: HIG/motion] |

### Reduce Motion [A: HIG/accessibility]
- "Tightening animation springs to reduce bounce effects": set bounce to 0 in every preset.
- "Tracking animations directly with people's gestures": keep these.
- "Avoiding animating depth changes in z-axis layers": no scale-in zooms.
- "Replacing transitions in x-, y-, and z-axes with fades".
- "Avoiding animating into and out of blurs".
- Reduce "automatic and repetitive animations, including zooming, scaling, and peripheral motion".

For Où Prier this means:
- Map camera flies become a short fade or a jump, with no long `animateCamera` arcs.
- Marker selection uses a colour change instead of scaling.
- Welcome-screen parallax is removed.
- The compass dial still rotates, because it is tracking the sensor rather than decorating.

RN: Reanimated `useReducedMotion()` and per-animation `reduceMotion: ReduceMotion.System` [B: Reanimated docs]. `AccessibilityInfo.isReduceMotionEnabled()` [B: RN docs].

---

## 7. Haptics

**Apple's taxonomy** [A: HIG/playing-haptics; Doc/uikit/ui*feedbackgenerator; Doc/swiftui/sensoryfeedback]
- **Selection**: "feedback while the values of a UI element are changing" / "movement through a series of discrete values".
- **Impact**: "a physical metaphor… a tap when a view snaps into place or a thud when two heavy objects collide". Styles:
  - light: small, light elements
  - medium: moderately sized elements
  - heavy: large, heavy elements
  - soft: "a large amount of compression or elasticity"
  - rigid: "a small amount of compression or elasticity"
- **Notification**: "the outcome of a task or action". Types are success, warning and error.
- SwiftUI also exposes `.increase` / `.decrease` (value crossed a threshold), `.start` / `.stop`, `.alignment` ("alignment of a dragged item"), `.levelChange`, and new `press` / `release` feedback for controls [A: Doc/swiftui/sensoryfeedback].
- Rules: use patterns "according to their documented meanings"; be consistent; "avoid overusing"; prefer short haptics for discrete events; match intensity to the animation; make haptics optional [A].
- Standard controls already play haptics (switches, pickers, sliders, context menus), so don't add a second one [A: HIG/playing-haptics].

**Expo mapping (`expo-haptics`)** [B: Expo docs]: `selectionAsync()`, `impactAsync(ImpactFeedbackStyle.Light|Medium|Heavy|Soft|Rigid)`, `notificationAsync(NotificationFeedbackType.Success|Warning|Error)`. Fire on the UI-thread event (`runOnJS` at gesture end is acceptable).

| Où Prier moment | Haptic | Rationale |
|---|---|---|
| Selecting a filter chip (toggle on/off) | `selectionAsync` | Discrete value change [A meaning] |
| Switching a segmented control | None if native (it plays its own). If custom: `selectionAsync` on value change, not on touch-down | [A] |
| Selecting a map marker | `selectionAsync`, or `impact Light` if the marker visibly "pops" (pick one and keep it consistent) | Apple Maps plays a light tick on pin selection [C] |
| Sheet snapping to a detent after a drag | `impact Light` (or `Soft`) once, on arrival, only for user drags, never for programmatic moves | "Tap when a view snaps into place" [A]. Native sheets play nothing on detent change [C], so keep it subtle or omit |
| Pull-to-refresh threshold reached | Native `RefreshControl` handles it; add nothing | [C] |
| Saving a place (form submit succeeded) | `notification Success` | Outcome of a task [A] |
| Confirming "I prayed here" | `notification Success` (optionally with the bouncy checkmark) | Significant completed action [A: HIG/feedback "confirm that a significant action… has completed"] |
| Validation error / network failure on save | `notification Error`. Use `Warning` for "this place may already exist" | [A] |
| Long-press opening a context menu | System plays it automatically | [A] |
| Compass pointing at the qibla | **Once on entering alignment**: `impact Medium` or `notification Success`. Hysteresis: enter at ±3°, leave at ±8° so it can't chatter. Nothing while rotating, except optionally a `selectionAsync` tick every 30° crossed (the dial ticks) | The iOS Compass app plays a light click as the heading passes major ticks and a firmer one when aligned to a locked bearing [C, unverified recollection]. Don't buzz continuously: "prefer short haptics… for discrete events" [A] |
| Next prayer time reached (app foreground) | `notification Success` once, or nothing | [C] |

---

## 8. Components

### 8.1 Bottom sheets
- **Detents** [A: HIG/sheets, Doc/uikit/uisheetpresentationcontroller]: system detents are **medium (≈half)** and **large (full)**, plus any number of custom heights. A grabber is included for resizable sheets: tapping it cycles detents, and it supports VoiceOver. Users swipe down to dismiss. If there are unsaved changes, confirm with an action sheet. Use one sheet at a time.
- **Background interaction** [A: Doc/…/largestUndimmedDetentIdentifier, presentationBackgroundInteraction]: by default a non-interactive dimming view is added at all detents. Setting the largest undimmed detent (e.g. medium) leaves the content behind interactive at that size and below. Maps-style persistent sheets keep the map interactive at small and medium and dim only at large [C, Maps observed].
- **Scroll to drag hand-off** [A: Doc/…/prefersScrollingExpandsWhenScrolledToEdge]: by default "scrolling up in the sheet increases its detent instead of scrolling the sheet's content. After the sheet reaches its largest detent, scrolling begins". Conversely, pulling down while the content is at scroll-top drags the sheet down [C]. A custom sheet must replicate both directions (gorhom's `BottomSheetFlatList` does).
- **iOS 26 look** [A: WWDC25-284, WWDC25-356]: sheets are Liquid Glass and "adapt their appearance from smaller to larger heights". At small heights the sheet floats inset from the screen edges with glass. As it is dragged up, glass "becomes more opaque and gently grow[s] in size". At large it is opaque and edge-to-edge. Pair with dimming for modal tasks; skip dimming for parallel tasks.
- Buttons [A: HIG/sheets]: Cancel goes at top-leading, Done at top-trailing (prominent, tinted). Don't show Cancel + Done + Back together. In iOS 26 the close button is an "xmark" glass circle and Done is a tinted checkmark circle [A: WWDC25-356 "often as a blue checkmark"].
- **RN**:
  - For modal sheets (add-place form, filters), use native form sheets: `react-native-screens` / expo-router `presentation: 'formSheet'` with `sheetAllowedDetents`, `sheetGrabberVisible`, `sheetLargestUndimmedDetentIndex`, `sheetCornerRadius` [B: react-native-screens docs]. These are real `UISheetPresentationController`s, giving free glass, spring, keyboard handling and elevated colours.
  - The persistent map sheet usually needs `@gorhom/bottom-sheet` (or a native sheet with largest-undimmed = medium and no swipe-to-dismiss).

### 8.2 Tab bar (iOS 26+)
- Floats above content at the bottom on a Liquid Glass capsule; content scrolls beneath [A: HIG/tab-bars].
- **Minimise on scroll**: `.onScrollDown` collapses the bar to a small glass pill showing the selected tab, and it re-expands on scrolling back up or tapping. `.onScrollUp` is for bottom-aligned content [A: Doc/uikit/uitabbarcontroller/minimizebehavior, WWDC25-284].
- Accessory view above the bar (e.g. MiniPlayer) can move inline when minimised [A]. A "next prayer in 12 min" accessory is a plausible fit for Où Prier [C]. Don't place screen-specific actions there [A: WWDC25-356].
- Optional dedicated **Search tab** at the trailing end, set apart from the other tabs [A: HIG/tab-bars, WWDC25-356].
- Rules [A: HIG/tab-bars]:
  - Navigation only, never actions. So "Add a place" is not a tab. Make it a toolbar or "+" button.
  - Always visible except under modals.
  - Never disable or hide tabs.
  - Single-word labels, filled SF Symbols, badges only for critical info.
  - "Avoid applying a similar color to tab labels and content layer backgrounds" (relevant over a green-heavy map).
- **RN**: expo-router **Native Tabs** (`expo-router/unstable-native-tabs`) or `react-native-bottom-tabs` render a real `UITabBarController`, including glass and `minimizeBehavior` [B: Expo/Callstack docs; API marked unstable as of SDK 54–55, verify]. A JS-drawn tab bar cannot reproduce the morphing glass. If JS is unavoidable: floating capsule, inset ≈ 16 pt from the sides, ≈ 8 pt above the home indicator, glass or `BlurView` background, no top hairline [C].

### 8.3 Navigation bars and large titles
- Large titles help orientation. They collapse to the inline title on scroll and return at the top [A: HIG/toolbars]. In iOS 26, "Large titles are now placed at the top of the content scroll view, and scroll with the content", with an optional **subtitle** below the title (Mail shows the unread count) [A: WWDC25-284]. A good fit for the prayer tab: "Prières" with subtitle "Montréal · Méthode ISNA".
- Bar backgrounds are transparent by default in iOS 26. Bar buttons sit on glass, and scroll edge effects provide separation [A: WWDC25-284].
- Use the standard Back chevron and Close xmark, with no "Back" text label [A: HIG/toolbars].
- Prefer symbols over text for actions, except where no clear symbol exists ("Edit", "Select"). Don't group a text button with a symbol button. Use one primary action, at the trailing side, with `.prominent` style [A: HIG/toolbars, WWDC25-356].
- RN: native-stack `headerLargeTitle: true`, `headerTransparent: true`, `headerBlurEffect` not needed on iOS 26 [B: react-native-screens].

### 8.4 Search fields
- Search starts on typing, shows recent and suggested searches, and puts the most relevant results first. Use a scope bar or tokens for categories [A: HIG/search-fields].
- iOS placement options [A: HIG/search-fields, WWDC25-284]:
  - as a tab
  - in a **bottom** toolbar (preferred "if there's room": "keeps the search experience easy to reach"; iPhone moves the search bar to the bottom toolbar automatically in iOS 26)
  - at the top when bottom content must not be covered
  - inline above the list it filters, optionally pinned on scroll
- Tapping a bottom search control "animates into a search field above the keyboard".
- Field shape on iOS 26: glass capsule with magnifier glyph, placeholder in tertiaryLabel, clear (xmark.circle.fill) button while text is present, and Cancel or close on focus [C].

### 8.5 Inset grouped lists (Settings)
- Use the grouped style "uses headers, footers, and additional space to separate groups" [A: HIG/lists-and-tables].
- A disclosure chevron means drill-in. An info (ⓘ) button only reveals more info, never navigates [A].
- Switches belong only in list rows; outside lists use a toggle-style button [A: HIG/toggles].
- Context menus hide unavailable items. Destructive items go last and red, with ≤ 3 groups [A: HIG/context-menus].
- Metrics [C/B, see §3]:
  - Background `systemGroupedBackground`, card `secondarySystemGroupedBackground`.
  - Row ≥ 44 pt (≈52 in iOS 26 Settings [C]).
  - Leading icon tile ≈30 pt, white SF Symbol, colourful fill (one colour per category, e.g. green notifications, blue location, gray general).
  - Title in Body/label, trailing value in Body/secondaryLabel, chevron `chevron.right` at ≈13–14 pt semibold in tertiaryLabel.
  - Separators inset to text start.
  - Section header and footer in Footnote/secondaryLabel. Footers explain consequences.
- Selection highlight: row background flashes `systemGray4`/`systemGray5`, then fades out after navigation returns [C].

### 8.6 Buttons
- One or two prominent buttons per view at most. Distinguish by **style, not size**. Every custom button needs a **press state**. Hit region ≥ 44×44 [A: HIG/buttons].
- Roles: primary = accent fill; destructive = system red; never make destructive the primary. Labels are title-case verbs ("Add Place", in French "Ajouter un lieu") [A].
- Styles (iOS 26) [A names, C metrics]:
  - prominent glass (accent-tinted fill, white label)
  - glass (neutral)
  - tinted (accent label on ≈15% accent fill)
  - plain (accent text, no background)
  - All capsule-shaped.
- Control sizes: small ≈28–32 pt, regular ≈36–44 pt, large ≈50 pt (full-width form CTA), extraLarge ≈56–64 pt [C].

### 8.7 Segmented controls
- ≤ 5 segments on iPhone, equal widths, all text or all icons, noun labels [A: HIG/segmented-controls].
- iOS 26 look: capsule track in tertiarySystemFill, a glass/white thumb that slides with a spring (and briefly takes on a glass "lens" while dragged) [C].
- RN: `@react-native-segmented-control/segmented-control` is native [B].

### 8.8 Toggles
- The native switch is green by default, and it may take the app accent [A: HIG/toggles].
- iOS 26 switch: wider capsule. The knob becomes Liquid Glass while dragged [A: HIG/materials, "Sliders and Toggles… take on a Liquid Glass appearance"].
- Use RN `Switch` (native). Don't draw your own.

### 8.9 Context menus
- Long-press opens a preview plus menu. Items must also be reachable in the main UI. Keep it short, one submenu level, ≈3 groups, destructive last [A: HIG/context-menus].
- For place rows and markers: Itinéraire, Partager, Copier l'adresse, Signaler.
- RN: `react-native-ios-context-menu`, `zeego`, or `@expo/ui` ContextMenu (native) [B].

### 8.10 Pull to refresh
- Use native `RefreshControl` on the list, not a custom spinner. It fires its own haptic and matches the tint [C].
- Avoid on the map. Refresh automatically on region change instead.

### 8.11 Empty states
- "If a section is empty, explain why its content is unavailable" [A: HIG/tab-bars].
- Pattern (SwiftUI `ContentUnavailableView`) [C metrics]:
  - SF Symbol ≈48–56 pt in secondaryLabel
  - Title 2 bold title
  - Body/secondaryLabel description, one sentence, centred (short text is the one case where centring is right)
  - Optional single tinted button
  - Vertically centred in the available area
- Example: "Aucun lieu à proximité" / "Élargissez la zone ou ajoutez un lieu." / [Ajouter un lieu].

### 8.12 Loading placeholders
- "Show something as soon as possible… placeholder text, graphics" [A: HIG/loading]. Use system progress indicators when it takes more than a moment [A].
- Pattern: skeleton rows in the real layout with `systemFill` blocks (radius matching the real element), a subtle opacity pulse 0.5↔1 over ≈1 s, and no shimmer gradient sweep [C]. Under Reduce Motion, use static placeholders.
- Indeterminate spinner: native `ActivityIndicator`, only when there is no layout to skeleton.

### 8.13 Alerts vs sheets vs inline messages [A: HIG/alerts, HIG/feedback, HIG/modality]
- **Alert**: only critical, actionable info. Up to 3 buttons. Never purely informational, never at launch, never for undoable actions. Title states the situation and buttons are verbs ("Supprimer", not "OK"). Cancel is always titled "Cancel/Annuler", and the default button is trailing.
- **Action sheet / confirmation dialog**: choices about an action the user initiated (discard draft?). In iOS 26 it springs from the source control, has no Cancel when anchored, and dismisses on tap-outside [A: WWDC25-356, WWDC25-284].
- **Inline status**: preferred for status: "integrating status feedback into your interface… near the items it describes" [A: HIG/feedback]. Use it for offline, location denied, and "lieu enregistré".
- **No toasts or snackbars.** iOS has no toast component. Use an inline banner in the content, a checkmark morph in the button, or a success haptic [C, from the above].

---

## 9. Apple Maps as the model for the map screen

What Apple states: Maps puts floating Liquid Glass buttons over the map and removes them when the sheet expands [A: WWDC25-284]; place cards come in callout or sheet styles [A: HIG/maps]; markers are tinted and clustered; selection gets distinct styling; logo and legal sit 10 pt above the card's lowest rest [A: HIG/maps]. Everything else in this section is **[C] observation of Maps on iOS 26** (the iOS 27 changes reported are only the glass opacity slider). Third-party roundups confirm: translucent search and navigation, larger place icons, more rounded cards and buttons, UI "separated from the edges of the screen", and a floating directions button at bottom-right [B: MacRumors iOS 26 Maps guide; Neowin; 9to5Mac].

**Persistent sheet and detents** [C]
1. **Collapsed** (≈ 80–100 pt plus safe area). This is a floating glass card inset ≈8 pt from the sides and bottom, with concentric corners. It contains one row: the search field capsule ("Rechercher dans Plans") and the user's avatar/profile button at trailing. The map fills everything else.
2. **Medium** (≈45–50% height). The search field stays at the top of the sheet. Below it: Favourites (horizontal row of round icon buttons), Recents, Guides, as an inset-grouped style list. The map stays interactive and undimmed.
3. **Large** (full height minus ≈ status-bar gap). Opaque, edge-to-edge, list scrolls. The floating map buttons fade out (no glass on glass). The map behind is dimmed slightly or simply covered.

Drag is 1:1 with projection snapping and a slight bounce on hard flings. Scrolling at the top of the list drags the sheet; scrolling the list only happens at large.

**Search** [C]: tapping the field expands the sheet to large with keyboard up. It shows recent searches and category suggestion chips. Results list as rows: category-coloured round icon, name (Headline), category · distance · open status (Subhead/secondary). Results also appear as markers on the map, and the map refits when the sheet goes back to medium.

**Selecting a place** (marker tap or result tap) [C]
- The marker animates: the small dot or glyph balloon scales up (≈1.0→1.3–1.5) into a larger pin with the category glyph, with a snappy spring and a light tick. Others stay small. The label shows under the selected marker.
- The **place card replaces the sheet content** and moves to the medium detent (or a smaller custom "peek" detent):
  - Header: name (Title 2 bold), category · distance, close button (xmark glass circle) and share/more at trailing.
  - **Action row**: horizontal capsule buttons, equal height (≈ 50 pt). The first is **prominent** ("Itinéraire" with travel time, in the accent fill); then Appeler, Site web, Plus/… as glass or tinted buttons.
  - Below: photos strip, hours (open now in green, closes at…), ratings, address, "Signaler un problème", then more as the sheet expands.
- The **map recentres** so the selected place sits in the visible region above the sheet, not under it. This is a camera animation with an offset equal to sheet height ÷ 2. HIG: "Keep the location on your map visible when displaying a place card" [A: HIG/maps].
- Back/close returns to the previous sheet state (search results or home) with the previous detent.

**Floating map controls** [C; A for glass usage]
- Top-trailing, below the status bar: one vertical glass capsule (≈44 pt wide) with **Map mode/layers** (map icon) and **Current location** (location arrow; tapping cycles follow → heading).
- **Compass** appears beneath it only when the map is rotated; tapping it resets north.
- iOS 26 adds the floating directions button near the bottom-right [B].
- Controls move up and down with the sheet up to medium, and hide at large.

**User location indicator** [B/C]: the system blue dot with white ring and accuracy halo, plus a heading cone when available. Use the native one (`showsUserLocation`), never a custom dot. The dot uses system blue, not the brand colour.

**What Où Prier (which HAS a tab bar) should copy**
- Copy:
  - The map full-bleed under status bar and tab bar.
  - The persistent sheet with three detents and the search field in the sheet.
  - Chips under the search field (Mosquées · Salles de prière · Ouvert maintenant).
  - Place card in the sheet with a prominent "Itinéraire" plus secondary actions.
  - Selected-marker grow and recentre-above-sheet.
  - Floating glass location button top-trailing, hidden at large.
  - Clustering [A: HIG/maps].
  - The **muted map emphasis style**, so your green markers stand out: "muted… desaturated… great if you have a lot of information-rich content" [A: HIG/maps].
- Adapt like **Find My** [C]: Find My (iOS 18+) puts its People / Devices / Items / Me sections inside the sheet as a segmented header rather than in a system tab bar. Où Prier has app-level tabs (Carte, Prières, Réglages), so keep the **system tab bar**, and have the sheet's collapsed detent sit **above the floating tab bar**. The bottom inset is the tab-bar height plus a gap, not the home indicator.
  - When the sheet goes to large, either keep the tab bar visible (sheet ends above it; recommended) or set tab-bar minimise behaviour so it collapses as the list scrolls [A: HIG/tab-bars allows minimise; C for the choice].
  - Never hide the tab bar entirely [A].
  - Avoid stacking glass on glass at the seam: the sheet's glass and the tab bar's glass shouldn't overlap [A principle].
- Don't copy:
  - The avatar button.
  - Maps' own pin red and blue.
  - The Guides and Recents complexity.
  - Replicating Apple Maps' visual identity in custom-drawn tiles: "Don't try to replicate the appearance of Apple Maps" (stated for indoor maps) [A: HIG/maps].
  - Covering the Apple logo and Legal permanently [A].

**Add-a-place flow** (pick position, then form) [C, consistent with A: HIG/modality, HIG/sheets]
- Present as a modal form sheet (large detent): step 1 is a full map with a **fixed centre pin**. The map pans under it, Maps' "drop pin" style: the pin lifts by 8–12 pt while the map moves and drops with a light impact when it stops.
- The address resolves live in a small glass label above the pin.
- Cancel is top-leading. "Suivant" is top-trailing, prominent.
- Step 2 is the form, pushed inside the same sheet (Back replaces Cancel; final step shows Done/"Ajouter").
- On swipe-down with edits, ask via action sheet.

---

## 10. Other first-party apps as models [C unless tagged]

**Compass**
- Full-screen dial on black. Tick marks every 2–3°, labelled every 30° with degree numbers, and cardinal letters N/E/S/W, with N in red at the top of the dial. Large heading readout under or inside the dial ("212° SO"), in thin-to-regular large numerals with tabular digits. Coordinates and elevation are in small text below.
- A fixed vertical line at the top shows device heading. The dial rotates under it, smoothly low-pass filtered with no jitter. Rotation must take the shortest path: unwrap angles so 359°→1° doesn't spin the long way.
- Tap to lock a bearing: a red arc then shows the deviation between the current heading and the locked bearing.
- The inner crosshair is a level, and turns green when flat.
- For the qibla: show the qibla as a locked-bearing-style marker on the dial (a green Kaaba glyph), with the deviation arc in accent green. On alignment (±3°), the arc and marker fill solid and the readout says "Aligné". Play one success/medium haptic (see §7). Calibration prompt: inline text, not an alert.
- VoiceOver: announce "Qibla à 15 degrés à droite" every few seconds via `accessibilityLiveRegion` or announcements, plus a final "Aligné avec la qibla".

**Weather**
- Hero at top: city name (Title 1/Large Title), huge temperature (thin-weight ≈96 pt numerals), condition, H/L. It shrinks and fades as you scroll until only a compact one-line header remains.
- Below are **modular cards** in a translucent material over the animated background. Each card has a small uppercase-ish caption header with an SF Symbol in secondary colour.
- Card headers stick and the card content collapses under them as it scrolls off ("sticky headers").
- Prayer tab mapping: hero = next prayer name + countdown (Rounded, tabular, ≈64–80 pt) + "dans 1 h 12"; cards = today's timetable, qibla compass, calculation method; sticky card headers.

**Clock (World Clock / Alarms) as the timetable model**
- Plain list rows ≈ 80–90 pt tall: leading small secondary text (label, e.g. "Asr") with the **large time on the trailing side** in thin or light large numerals (≈ 48–56 pt), tabular. Hairline separators full-width inset.
- In Où Prier, the next prayer row is highlighted with accent-coloured text, or an accent "Prochaine" capsule badge, not a filled coloured row. Past prayers go to secondaryLabel.
- Avoid light weights below ≈ 34 pt [A: HIG/typography warns against light weights at small sizes].

**Settings**: inset grouped list (§8.5). Search sits at the bottom or top. Detail pages push with large titles. Toggles act immediately with no Save button. Pickers drill into a list with a checkmark on the selected row.

**Reminders / Notes / Contacts forms**
- Inset-grouped form in a large sheet. Fields are full-width rows with **placeholder as the label** (no floating labels, no outlined boxes). Multi-line notes rows auto-grow.
- Keyboard: the sheet's content scrolls so the focused field sits above the keyboard (`automaticallyAdjustKeyboardInsets` / `KeyboardAvoidingView` only as fallback). Return moves to the next field. An input accessory bar is optional.
- Drag the list to dismiss the keyboard interactively (`keyboardDismissMode="interactive"`).
- Done/Ajouter stays disabled until the form is valid. Validation errors appear inline under the field in red Footnote, not as alerts.
- Swipe-to-dismiss with unsaved edits triggers a confirmation action sheet [A: HIG/sheets].

---

## 11. Accessibility that affects feel

| Setting | Requirement | RN hook |
|---|---|---|
| Dynamic Type | All text scales; stacked layouts at AX sizes; minimal truncation; scale icons [A: HIG/typography] | `allowFontScaling` (default true), `PixelRatio.getFontScale()`, `maxFontSizeMultiplier` per style |
| Bold Text | System fonts honour it automatically; custom fonts must too [A: HIG/typography] | `AccessibilityInfo.isBoldTextEnabled()` |
| Reduce Motion | §6 list [A: HIG/accessibility] | `useReducedMotion()` (Reanimated), `isReduceMotionEnabled()` |
| Reduce Transparency | Replace blur/glass with solid semantic backgrounds [A: HIG/materials, C for implementation] | `isReduceTransparencyEnabled()` + listener |
| Increase Contrast | Colours must have high-contrast variants; prefer system colours [A: HIG/color, HIG/accessibility] | `PlatformColor` (automatic), `DynamicColorIOS({highContrastLight, highContrastDark})` |
| Contrast minimums | 4.5:1 (≤17 pt), 3:1 (≥18 pt or bold); aim 7:1 for small custom text [A] | Check brand green in all 4 variants |
| Hit targets | 44×44 pt [A] | `hitSlop` for small glyph buttons |
| VoiceOver: labels | "Provide alternative labels for all key interface elements"; describe meaningful images; hide decorative ones; announce layout changes; group related elements [A: HIG/voiceover] | `accessibilityLabel`, `accessible` grouping on rows, `importantForAccessibility="no"` / `accessibilityElementsHidden` for decoration, `AccessibilityInfo.announceForAccessibility` |
| VoiceOver: map | Each marker labelled "Mosquée Al-Rawdah, 350 mètres, ouverte"; cluster "12 lieux, toucher deux fois pour zoomer". Offer the **list** as the accessible equivalent of the map [C] | Marker `accessibilityLabel` |
| VoiceOver: compass | The dial is an `adjustable` or summary element: "Qibla : tournez de 15 degrés vers la droite"; announce alignment [C] | `accessibilityRole="adjustable"` / live region |
| VoiceOver: sheet | The grabber is accessible in native sheets ("works with VoiceOver so people can resize the sheet") [A: HIG/sheets]. A custom sheet needs an accessible "Agrandir/Réduire" action | `accessibilityActions` |
| Haptics optional | Don't convey anything only by haptic or only by motion [A: HIG/motion, HIG/playing-haptics] | Pair with visual state |

---

## 12. Anti-patterns that read as "not iOS"

1. Custom or brand fonts for body and UI text, or Light/Thin weights at small sizes [A: HIG/typography].
2. Manual `letterSpacing` on system text, or all-caps tracked labels everywhere [C].
3. Material ripples, Android-style FABs, raised "elevation" shadows on every card [C].
4. Linear or ease-in-out tweens for movement, animations that ignore finger velocity, and animations that block input until finished [A: WWDC23-10158, HIG/motion].
5. Bouncy springs on taps and programmatic changes. Bounce > 0.4 anywhere [A: WWDC18-803, WWDC23-10158].
6. Opaque, colour-filled navigation or tab bars (e.g. a green bar), or a top hairline on the tab bar. In iOS 26 bars are transparent glass over content [A: WWDC25-284, HIG/toolbars].
7. A JS-drawn fake tab bar that doesn't float, doesn't minimise, and has an "Add" action tab [A: HIG/tab-bars].
8. Hamburger or side drawer menus instead of tabs [C, consistent with A: HIG/tab-bars].
9. Toasts or snackbars [C]. Alerts used for information or success, or "OK"-only alerts [A: HIG/alerts].
10. Targets under 44 pt (tiny "x" icons, 32 pt chips without hitSlop) [A].
11. Centred multi-line body text and centred long onboarding paragraphs [A: WWDC25-356 "left-aligned"]. Centring is fine for short empty-state copy only.
12. Hard-coded hex colours with no dark mode, `#007AFF` blue, pure gray text on gray, or brand colour used for both links and plain text [A: HIG/color].
13. Glass or blur on content cards and list rows (content layer), glass stacked on glass, or multiple tinted glass buttons [A: HIG/materials, WWDC25-284].
14. Non-continuous (circular-arc) corners, and inner radii that are not concentric with outer radii [A: WWDC25-356; B: `borderCurve`].
15. Custom-drawn switches, segmented controls and date pickers that don't behave like the native ones (no haptics, wrong spring) [A: HIG/toggles, HIG/playing-haptics].
16. Spinners on blank screens instead of placeholders or cached content. Splash screens with logos [A: HIG/loading, HIG/launching].
17. Haptics on every tap, continuous vibration, and success haptics for non-events [A: HIG/playing-haptics].
18. A "Back" text button, custom back arrows, or swipe-back disabled [A: HIG/toolbars].
19. Modal on modal, sheets that open other sheets, or sheets without swipe-to-dismiss [A: HIG/sheets, HIG/modality].
20. A custom user-location dot, covering the Apple Maps logo and Legal permanently, or markers that can't be told apart without colour [A: HIG/maps, HIG/color].
21. Floating labels or outlined Material text fields in forms. Validation via alert [C].
22. Ignoring Dynamic Type (fixed `allowFontScaling={false}`) or truncating at large sizes [A].
23. Asking for location permission on first launch with no context. Ask in context (onboarding step or first map use) with an explanation [A: HIG/onboarding "integrating the permission request into your onboarding flow"].

---

## What could not be verified
- **Semantic colour hex/alpha values** (label, backgrounds, separator, fills) are not on any reachable Apple page. Those listed are third-party iOS 13–18 values. Use `PlatformColor` at runtime.
- **Corner radii, row heights, tab bar, search field and switch dimensions on iOS 26/27**: Apple publishes no numbers (design kits are Figma/Sketch files, not fetched). Every such figure is tagged [C] or [B].
- **Apple Maps layout details** (detent heights, button placement, marker animation) and **Compass app haptic behaviour** come from my observation and memory. Third-party write-ups found were feature roundups, not UI specs.
- **WWDC26 / iOS 27 design sessions**: no session transcript was located; only press coverage of the Liquid Glass opacity slider.
- **RN/Expo library APIs** (`expo-glass-effect`, Native Tabs, react-native-screens `formSheet` detent props, `ui-rounded`, `borderCurve`) are described from library documentation knowledge and not re-checked against current versions in this session.
- HIG pages `navigation-bars` and `refresh-content-controls` returned 404 (those topics are now covered inside toolbars and other pages).
