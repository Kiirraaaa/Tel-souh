# Toolbox: making Où Prier feel native on iPhone (Expo SDK 58)

Verified on 2026-11-24 against the installed `node_modules` of `/home/user/Tel-souh/ou-prier` (expo 58.0.23, RN 0.88.1, expo-router 58.0.30, reanimated 4.7.1, worklets 0.13.0, gesture-handler 3.3.0, screens 4.30.1, TypeScript 6). Packages that are not installed were downloaded with `npm pack` into `dl-toolbox/pkgs/` (expo-haptics 58.0.8, expo-blur 58.0.6, react-native-maps 1.29.11, expo-maps 58.0.11, react-native-keyboard-controller 1.22.7, @react-native-segmented-control/segmented-control 2.5.7, @gorhom/bottom-sheet 5.2.14, expo-image 58.0.18).

**Paths.** `NM` = `/home/user/Tel-souh/ou-prier/node_modules`. `DL` = `/tmp/claude-0/-home-user-Tel-souh/5a2194af-538f-5bff-b67e-2d58bc23a721/scratchpad/design/dl-toolbox`.

**Type-checking.** Every snippet marked **[tsc ✓]** was compiled with `tsc` (strict, the project's compiler options, project `node_modules`). The files are in `DL/typecheck/` (`01-tabs.tsx` … `13-expo-ui-seg.tsx`). A deliberately wrong snippet was rejected, which shows the setup catches errors.

**Confidence labels.**
- **[source]**: read in the installed or packed source/typings.
- **[doc]**: Expo / Software Mansion docs on GitHub (`expo/expo@sdk-58/docs`, `expo/skills@main`, `software-mansion/*@main`).
- **[issue]**: GitHub issue.
- **[UNVERIFIED]**: inferred, or needs a device.

---

## 0. Expo Go facts (read first)

The owner tests in **Expo Go**. I checked what Expo Go actually bundles in two files:
- `apps/expo-go/package.json` on branch `sdk-58`.
- `apps/expo-go/ios/Podfile.lock` (both saved in `DL/expo-repo/`).

| Native module | Expo Go iOS pod (Podfile.lock) | Version in Expo Go | Version the project would use |
|---|---|---|---|
| ExpoRouter (link preview, toolbar modules) | ✓ | 58.0.32 | 58.0.30 installed |
| **ExpoGlassEffect** | ✓ (transitive dependency of `expo-router`) | 58.0.5 | 58.0.5 installed |
| **ExpoSymbols** | ✓ (peer dependency of `expo-router`) | 58.0.5 | 58.0.4 installed |
| ExpoBlur | ✓ | 58.0.6 | `~58.0.5` |
| ExpoHaptics | ✓ | 58.0.8 | `~58.0.7` |
| ExpoUI | ✓ | 58.0.29 | 58.0.27 installed |
| ExpoMaps | ✓ | 58.0.11 | `~58.0.11` |
| ExpoImage | ✓ | 58.0.18 | `~58.0.18` |
| react-native-maps | ✓ **`Maps` subspec only, no `Google` subspec** | 1.29.11 | 1.29.11 |
| react-native-keyboard-controller | ✓ | 1.22.7 | 1.22.7 |
| react-native-segmented-control | ✓ | 2.5.7 | 2.5.7 |
| RNReanimated / RNWorklets / RNGestureHandler | ✓ | 4.7.1 / 0.13.0 / 3.3.0 | same |
| RNScreens | ✓ | 4.30.1 | 4.30.1 |

- `expo-glass-effect` and `expo-symbols` **are in Expo Go**. They are not listed in `package.json`; they come from expo-router's dependencies (`NM/expo-router/package.json`: `dependencies["expo-glass-effect"]`, `peerDependencies["expo-symbols"]`) and both pods appear in Podfile.lock. **[source]**
- `@gorhom/bottom-sheet` is pure JavaScript, so it needs no native module. **[source]**
- Expo Go **cannot** change Reanimated static feature flags or Info.plist. Its defaults apply. **[doc]**

---

## 1. Native tab bar (`NativeTabs`)

### Import path
- **`expo-router/native-tabs`** is the SDK 58 path. **[source]** `NM/expo-router/package.json` exports `"./native-tabs": "./build/native-tabs/index.js"`.
- `expo-router/unstable-native-tabs` still exists, but every export is marked `@deprecated Use expo-router/native-tabs instead` (`build/unstable-native-tabs.d.ts`).
- Expo's own skills still show the old `unstable-native-tabs` path. Ignore them on this point.
- `expo-router/tabs` and `expo-router/js-tabs` point to the **same** file (`build/layouts/Tabs.js`), the JavaScript (React Navigation-style) tabs. `import { Tabs } from 'expo-router'` is deprecated.

### API **[source]** (`build/native-tabs/types.d.ts`, `common/elements.d.ts`, `NativeTabs.d.ts`)

`<NativeTabs>` props:

| Prop | Type | Platforms / notes |
|---|---|---|
| `tintColor` | `ColorValue` | selected tint |
| `iconColor` | `ColorValue \| {default?, selected?}` | |
| `labelStyle` | `StyleProp<{fontFamily,fontSize,fontStyle,fontWeight,color}> \| {default?, selected?}` | |
| `backgroundColor`, `blurEffect` (UIBlurEffect styles), `shadowColor`, `disableTransparentOnScrollEdge` | | **No effect on iOS 26+**: the system draws Liquid Glass |
| `badgeBackgroundColor` | `ColorValue` | |
| `hidden` | `boolean` | hides the bar; animated on iOS 18+ unless `disableHiddenAnimation` |
| `minimizeBehavior` | `'automatic' \| 'never' \| 'onScrollDown' \| 'onScrollUp'` | iOS 26+ |
| `sidebarAdaptable` | `boolean` | iPad sidebar (iOS 18+) |
| `preferredPlacement` | `'automatic' \| 'sidebar' \| 'tabBar'` | iOS 27+ |
| `activityEnabled` | `boolean` | React Activity for inactive tabs |
| `screenListeners` | `{ tabPress, focus, blur }` | `tabPress` cannot be prevented |
| `backBehavior`, `labelVisibilityMode`, `rippleColor`, `indicatorColor`, `disableIndicator`, `tabBarRespectsIMEInsets` | | Android |
| `unstable_nativeProps` | `TabsHostProps` from react-native-screens | escape hatch |

- Compound members: `NativeTabs.Trigger`, `.Trigger.Label`, `.Trigger.Icon`, `.Trigger.Badge`, `.Trigger.VectorIcon`, `NativeTabs.BottomAccessory` (iOS 26+, with `.usePlacement()` returning `'regular' | 'inline'`).

`<NativeTabs.Trigger name="…">` props:
- `hidden` (a hidden tab cannot be navigated to at all).
- `disabled` (visible but cannot be tapped; JavaScript navigation still works).
- `disablePopToTop`, `disableScrollToTop` (iOS).
- `role` (`'search'`, `'favorites'`, …; iOS system items; `'search'` becomes a separate search tab on iOS 26.1+).
- `prominent` (iOS 27+).
- `disableAutomaticContentInsets`.
- `contentStyle` (background colour, padding, alignment only).
- `testID`, `accessibilityLabel`, `listeners`, `unstable_nativeProps`.

`Trigger.Icon`:
- `sf: SFSymbol | {default?, selected}` (type-checked against `sf-symbols-typescript`).
- `xcasset`.
- `drawable` (Android).
- `md: AndroidSymbol | {default?, selected}` (Material Symbols name, Android).
- `src: ImageSource | ReactElement | {default?, selected}`.
- `renderingMode: 'template' | 'original'`.
- `selectedColor`.
- Priority on iOS: `sf` > `xcasset` > `src`. On Android: `drawable` > `md` > `src`.

`Trigger.Label`: `children: string`, `selectedStyle`, `hidden`.

`Trigger.Badge`: `children: string` (a single space `' '` shows a dot on web), `hidden`, `selectedBackgroundColor`.

`Trigger.VectorIcon`: `family` + `name`. This works with `@expo/vector-icons` (example in `elements.d.ts`), so MaterialCommunityIcons can be the Android/web icon with no new dependency.
- **Do not** use the `@react-native-vector-icons/get-image` route from the docs. It needs a development build (it is not in Expo Go). **[doc]**

### What renders on web **[source]** (`build/native-tabs/NativeTabsView.web.js`, `assets/native-tabs.module.css`)
- A **Radix UI Tabs** component: `role="tablist"` with `aria-label="Main"`, triggers with `role="tab"`, text = `title`.
- The bar is a **floating dark pill fixed 24 px from the top of the viewport** (`position: fixed; top: 24px; background: #272727`). It sits over the screen's top content.
- Icons are not rendered on web. All tab contents are force-mounted and hidden with `display:none`.
- No `testID` is passed to web triggers. Playwright would need `getByRole('tab', { name })`.

So: **do not ship native tabs on web.** Keep `expo-router/js-tabs` on web (see the layout below). That also keeps the existing Playwright selectors working.

### Safe area, insets and scrolling
- **iOS** **[source]** (`NativeTabsView.ios.js`):
  - Each tab screen is wrapped in its **own `SafeAreaProvider`**.
  - `overrideScrollViewContentInsetAdjustmentBehavior` is on unless `disableAutomaticContentInsets` is set.
  - The docs add: "the first `ScrollView` nested inside a native tabs screen has automatic content inset adjustment enabled." **[doc]**
  - Make the ScrollView or FlatList the **first child** of the screen. If you must wrap it, give the wrapper `collapsable={false}`. Otherwise scroll-to-top and edge detection break. **[doc]**
- **Android**: content is automatically wrapped in a react-native-screens `SafeAreaView` that applies the **bottom** inset. **[doc][source]**
- **Does `useSafeAreaInsets().bottom` include the tab bar height on iOS?**
  - Because each tab gets its own `SafeAreaProvider` measured from a view inside `UITabBarController`, it should return the tab bar height plus the home indicator. That is standard UIKit safe-area behaviour.
  - **[UNVERIFIED on device]**. Docs and search did not state it. Log `useSafeAreaInsets()` in the map tab on the iPhone before relying on it.
  - The docs say the tab bar height **cannot be measured** (it moves on iPad and visionOS). **[doc]**
- **Recommended**:
  - Use `<ScrollView contentInsetAdjustmentBehavior="automatic">` (or FlatList) as the screen root on list screens.
  - Use the bottom safe-area inset (not a hard-coded height) for overlays on the full-bleed map screen.
- The current `Screen` component wraps everything in `SafeAreaView` from safe-area-context. Under native tabs plus a native header, prefer `contentInsetAdjustmentBehavior="automatic"`. Keep `SafeAreaView` only on the map screen.

### Minimise on scroll
- `minimizeBehavior="onScrollDown"` (iOS 26+). It needs a real ScrollView as the first child. **[source][doc]**
- **FlatList is listed as "limited"**: no scroll-to-top or minimize, and edge detection can fail. Workaround: `disableTransparentOnScrollEdge`. **[doc]**

### Known limitations **[doc]**
- Android allows at most 5 tabs.
- The bar height cannot be measured.
- Native tabs cannot be nested.
- FlatList support is limited (see above).
- Tabs cannot be added or removed dynamically (it remounts the navigator).
- All tabs render eagerly (no lazy loading; use `useIsFocused` to defer heavy content).
- On iOS 26, `backgroundColor`/`blurEffect` have no effect.
- A white flash between tabs on iOS 26 happens unless the app is wrapped in `ThemeProvider` from `expo-router`. The app already does this in `src/app/_layout.tsx`.
- Native tabs do not render a header. Nest a `<Stack>` inside each tab.

### Differences from the current `expo-router/js-tabs`
- js-tabs uses `Tabs.Screen` with `options.tabBarIcon` render functions and a built-in JavaScript header.
- Native tabs use `Trigger` children, have **no header** (needs a nested Stack), and accept only icon *sources*, not render functions.
- Style props such as `tabBarStyle` have no native-tabs equivalent.

### Complete three-tab layout with a web fallback **[tsc ✓ `01-tabs.tsx`]**

Route files (groups do not change URLs: `/`, `/prayers`, `/settings` stay the same):

```
src/app/(tabs)/_layout.tsx            -> export default () => <AppTabs />
src/app/(tabs)/(map)/_layout.tsx      -> <Stack screenOptions={{ headerShown: false }} />
src/app/(tabs)/(map)/index.tsx        (current map screen)
src/app/(tabs)/(prayers)/_layout.tsx  -> <Stack> with a large title
src/app/(tabs)/(prayers)/prayers.tsx
src/app/(tabs)/(settings)/_layout.tsx -> <Stack> with a large title
src/app/(tabs)/(settings)/settings.tsx
src/components/navigation/AppTabs.tsx      (native: NativeTabs)
src/components/navigation/AppTabs.web.tsx  (web: current js-tabs code)
```

- Expo Router also supports `_layout.web.tsx` platform route files. A non-platform sibling is required (`getRoutesCore.js`). **[source]**
- The component split above is the variant shown in the docs. It keeps route files platform-free. **[doc]**

```tsx
// src/components/navigation/AppTabs.tsx  (iOS + Android)
import { NativeTabs } from 'expo-router/native-tabs';
import { DynamicColorIOS, Platform } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useI18n } from '@/i18n';

export function AppTabs() {
  const { t } = useI18n();
  const tint = Platform.OS === 'ios' ? DynamicColorIOS({ light: '#0E6B5C', dark: '#5CC8B4' }) : '#0E6B5C';
  return (
    <NativeTabs tintColor={tint} minimizeBehavior="onScrollDown">
      <NativeTabs.Trigger name="(map)" disableScrollToTop>
        <NativeTabs.Trigger.Label>{t('tabs.map')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon
          sf={{ default: 'map', selected: 'map.fill' }}
          src={<NativeTabs.Trigger.VectorIcon family={MaterialCommunityIcons} name="map-outline" />}
        />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(prayers)">
        <NativeTabs.Trigger.Label>{t('tabs.prayers')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="clock" md="schedule" />
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="(settings)">
        <NativeTabs.Trigger.Label>{t('tabs.settings')}</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="gearshape" md="settings" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
```

```tsx
// src/components/navigation/AppTabs.web.tsx: keep today's js-tabs (Playwright selectors unchanged)
import { Tabs } from 'expo-router/js-tabs';
// … same body as the current src/app/(tabs)/_layout.tsx, with names "(map)", "(prayers)", "(settings)"
// and headerShown: false on all three, because each group now has its own Stack header.
```

```tsx
// src/app/(tabs)/(prayers)/_layout.tsx
import { Stack } from 'expo-router';
export default function PrayersStack() {
  return (
    <Stack screenOptions={{
      headerLargeTitleEnabled: true,
      headerTransparent: { ios: true, android: false, web: false },
      headerBackButtonDisplayMode: 'minimal',
    }}>
      <Stack.Screen name="prayers" options={{ title: 'Horaires' }} />
    </Stack>
  );
}
// Screen: <ScrollView contentInsetAdjustmentBehavior="automatic"> as the FIRST child.
```

- Expo Go: ✓ (ExpoRouter, RNScreens 4.30.1 bundled).
- Pitfall: on web, the js-tabs header **and** the inner Stack header would both show. Hide one of them.

---

## 2. Native stack options (expo-router `Stack`, react-native-screens 4.30.1)

Source **[source]**: `NM/expo-router/build/react-navigation/native-stack/types.d.ts`, `build/layouts/StackClient.d.ts`, `build/layouts/stack-utils/**`. Type-checked in **[tsc ✓ `02-stack.tsx`]**.

### Header options that matter
- **`headerLargeTitleEnabled?: boolean`** (iOS). `headerLargeTitle` is deprecated.
- `headerLargeStyle`, `headerLargeTitleStyle`, `headerLargeTitleShadowVisible`.
- **`headerTransparent?: boolean | {ios?, android?, web?}`**. The default is `{ ios: true, android: false, web: false }`, but on iOS **only on iOS 26+ and only when no header background is set**.
  - The current root Stack sets `headerStyle.backgroundColor`, which **turns off the Liquid Glass header**. Remove it on iOS to get the native glass header.
- `headerBlurEffect` (iOS; UIBlurEffect style; needs `headerTransparent`). Do not combine it with `scrollEdgeEffects` on iOS 26.
- `scrollEdgeEffects?: { top?, bottom?, left?, right?: 'automatic'|'hard'|'soft'|'hidden' }` (iOS 26+).
- `headerBackButtonDisplayMode` (`'default'|'generic'|'minimal'`), `headerBackButtonMenuEnabled`.
- `headerSearchBarOptions?: SearchBarProps` (react-native-screens): `placeholder`, `onChangeText(e)`, `hideWhenScrolling`, `placement`, `obscureBackground`, `hideNavigationBar`, `autoCapitalize`, `inputType`, `onSearchButtonPress`, `onCancelButtonPress`, `ref`, …
  - The component form is `<Stack.SearchBar …/>`; skills say to prefer `Stack.SearchBar`. **[doc]**
- Native header buttons:
  - `unstable_headerLeftItems` / `unstable_headerRightItems` return `NativeStackHeaderItem[]`.
  - Or use **`Stack.Toolbar`** (below).

### Sheet presentation: every `sheet*` option that exists
`presentation?: 'card'|'modal'|'transparentModal'|'containedModal'|'containedTransparentModal'|'fullScreenModal'|'formSheet'|'pageSheet'`

| Option | Type | Notes |
|---|---|---|
| `sheetAllowedDetents` | `number[] \| 'fitToContents'` | ascending fractions; Android uses the first 3 only; default `[1.0]` |
| `sheetInitialDetentIndex` | `number \| 'last'` | default 0 |
| `sheetLargestUndimmedDetentIndex` | `number \| 'none' \| 'last'` | **content behind stays interactive up to this detent** (map panning) |
| `sheetGrabberVisible` | `boolean` | iOS |
| `sheetCornerRadius` | `number` | |
| `sheetExpandsWhenScrolledToEdge` | `boolean` | iOS, default true |
| `sheetElevation` | `number` | Android |
| `sheetShouldOverflowTopInset` | `boolean` | Android |
| `sheetResizeAnimationEnabled` | `boolean` | Android |
| `unstable_sheetFooter` | `() => ReactNode` | Android |

- Event `sheetDetentChange: { index, stable }` (on iOS `stable` is always true).
- `contentStyle: { backgroundColor: 'transparent' }` makes the sheet Liquid Glass on iOS 26 (skill). **[doc]**
- expo-router contains a `needsGlassFix` for `formSheet` (`fork/native-stack/createNativeStackNavigator.js`).
- **Preventing dismissal**:
  - `gestureEnabled: false` stops the swipe.
  - `usePreventRemove(condition, cb)` from `expo-router` (exported in `build/exports.d.ts`) handles back and programmatic removal.
- **Web**: the web `NativeStackView.js` only special-cases transparent presentations. A `formSheet` shows as an ordinary full-height screen with the JavaScript header on web. **[source]**
- The project comment ("a sheet is dismissed by dragging down — the very gesture used to move a map") stays valid for *modal* sheets.
  - Option: a `formSheet` with `sheetLargestUndimmedDetentIndex` and `gestureEnabled:false` over the map screen. This is a *native persistent sheet*.
  - But it is a modal presentation pushed on the root stack: it **covers the native tab bar** and is a separate route. **[UNVERIFIED on device]**
  - I do not recommend it for the main map sheet. It is good for "place details" over the map.

### `Stack.Toolbar`, `Stack.Header`, `Stack.Title`, `Stack.SearchBar`, `Stack.Screen.BackButton`
- `Stack.Toolbar placement: 'left' | 'right' | 'bottom'`.
- Children: `Stack.Toolbar.Button`, `.Menu`, `.MenuAction`, `.SearchBarSlot`, `.Spacer`, `.View`, `.Label`, `.Icon`, `.Badge`.
- `Button` props: `icon` (SF Symbol string on iOS, image source on Android), `onPress`, `accessibilityLabel`, `disabled`, `hidden`, `selected`, `tintColor`, `variant`, `separateBackground`, `hidesSharedBackground`, `image`, `iconRenderingMode`.
- Available on iOS since SDK 55, Android since SDK 56.
- **Renders nothing on web**. Every toolbar action needs an on-page equivalent on web. **[doc]** (`router/advanced/stack-toolbar.mdx` "Known limitations")
- The bottom toolbar can only be used in page components. Badges work only in left/right placements.
- `Stack.Header`: props `transparent`, `blurEffect`, `style{backgroundColor,color,shadowColor}`, `largeStyle`, `hidden`, `asChild`.

### Link previews, context menus, zoom
`Link.Preview`, `Link.Menu`, `Link.MenuAction`, `Link.Trigger`, `Link.AppleZoom`, `Link.AppleZoomTarget`; `usePreventZoomTransitionDismissal`, `useIsPreview` (`build/link/Link.d.ts`, `link/index.d.ts`).
- `Link.MenuAction` props: `children` (title), `icon: SFSymbol`, `destructive`, `disabled`, `isOn`, `subtitle`, `hidden`, `discoverabilityLabel`, `image`, `unstable_keepPresented`, `onPress`.
- `Link.Menu` props: `title`, `icon`, `inline`, `palette`, `destructive`, `elementSize`.
- **iOS-only. On other platforms menu/preview elements return `null`** (`elements.js` checks `process.env.EXPO_OS !== 'ios'`). On web the Link stays a plain anchor. **[source]**
- Expo Go: the `LinkPreviewNativeModule` and `RouterToolbarModule` are in `ExpoRouter` (`expo-module.config.json`), which Expo Go bundles. ✓ **[source]** (device behaviour **[UNVERIFIED]**)
- **Zoom transitions are alpha**, iOS 18+.
  - Avoid them between screens that have headers (known glitches).
  - Combined with `Link.Preview`, the target must be a modal.
  - There is a ~1 s latency issue (expo/expo#42797). **[doc]**
  - Do not use them for this app.

```tsx
// [tsc ✓ 02-stack.tsx]
<Link href="/place/abc">
  <Link.Trigger><Pressable><PlaceRow … /></Pressable></Link.Trigger>
  <Link.Preview />
  <Link.Menu>
    <Link.MenuAction icon="map" onPress={showOnMap}>Voir sur la carte</Link.MenuAction>
    <Link.MenuAction icon="flag" destructive onPress={report}>Signaler</Link.MenuAction>
  </Link.Menu>
</Link>

<Stack.Toolbar placement="right">
  <Stack.Toolbar.Button icon="square.and.arrow.up" accessibilityLabel="Partager" onPress={share} />
</Stack.Toolbar>
```

---

## 3. Glass and blur

### expo-glass-effect 58.0.5 (installed, in Expo Go) **[source]**
Exports: `GlassView`, `GlassContainer`, `isLiquidGlassAvailable()`, `isGlassEffectAPIAvailable()`.

- `GlassViewProps = ViewProps & { glassEffectStyle?: 'clear'|'regular'|'none' | { style, animate?, animationDuration? }; tintColor?: ColorValue; isInteractive?: boolean; colorScheme?: 'auto'|'light'|'dark'; ref? }`.
- `GlassContainerProps = ViewProps & { spacing?: number }`. Glass children merge within `spacing`.
- Non-iOS: `GlassView.js` returns a plain `<View {...props}/>`, and both availability helpers return `false`.
- iOS:
  - `isLiquidGlassAvailable()` reads the native constant. It does **not** reflect Reduce Transparency, so check `AccessibilityInfo.isReduceTransparencyEnabled()` as well.
  - `isGlassEffectAPIAvailable()` guards against iOS 26 betas that crash (expo/expo#40911). Check both.
- iOS < 26: falls back to a regular View. **[doc]**
- Pitfalls **[doc]**:
  - Never use `opacity < 1` on a GlassView or its parents (the glass disappears). Animate `glassEffectStyle` between `'regular'` and `'none'` with `{animate:true}`, or fade a wrapper while toggling the style.
  - Whether `isInteractive` can change after mount is **[UNVERIFIED]**: set it once.

### expo-blur ~58.0.5 (not installed; in Expo Go) **[source]** (packed 58.0.6)
- `BlurViewProps = ViewProps & { tint?: BlurTint; intensity?: number /*1–100, default 50*/; blurMethod?: 'none'|'dimezisBlurView'|'dimezisBlurViewSdk31Plus' /*Android, default 'none'*/; blurTarget?: RefObject<View> /*Android*/; blurReductionFactor?: number }`.
- `BlurTint`: `light`, `dark`, `default`, `extraLight`, `regular`, `prominent`, `systemUltraThinMaterial`/`Thin`/`Material`/`Thick`/`Chrome` (+ `…Light` / `…Dark`).
- Also exports `BlurTargetView`. On Android, wrap the content to blur in `BlurTargetView` and pass its ref as `blurTarget`; without it Android shows a translucent tint.
- **Web**: `BlurView.web.js` renders a View with CSS `backdropFilter: saturate(180%) blur(intensity*0.2 px)` plus a tint background. It works in Chromium/Playwright.
- Known issue: render the BlurView **after** dynamic content (FlatList) or it does not update. **[doc]**
- Do not animate `intensity` (expo-animation skill).

### Recommended `Material` wrapper **[tsc ✓ `03-material.tsx`]**
```tsx
import { useEffect, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from 'expo-glass-effect';
import { BlurView } from 'expo-blur';

function useReduceTransparency() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    void AccessibilityInfo.isReduceTransparencyEnabled().then(setOn);
    const sub = AccessibilityInfo.addEventListener('reduceTransparencyChanged', setOn);
    return () => sub.remove();
  }, []);
  return on;
}
const CAN_GLASS = Platform.OS === 'ios' && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

export function Material({ children, style, scheme, fallbackColor, interactive }: {
  children?: ReactNode; style?: StyleProp<ViewStyle>; scheme: 'light' | 'dark'; fallbackColor: string; interactive?: boolean;
}) {
  const reduceTransparency = useReduceTransparency();
  if (Platform.OS === 'ios' && !reduceTransparency) {
    if (CAN_GLASS) return <GlassView style={style} glassEffectStyle="regular" colorScheme={scheme} isInteractive={interactive}>{children}</GlassView>;
    return <BlurView style={style} intensity={80} tint={scheme === 'dark' ? 'systemChromeMaterialDark' : 'systemChromeMaterialLight'}>{children}</BlurView>;
  }
  return <View style={[{ backgroundColor: fallbackColor }, style]}>{children}</View>;   // web, Android, reduce-transparency
}
```
- Pass `scheme` from `useTheme()`. The app has its own theme toggle, so GlassView `colorScheme` must follow it rather than `'auto'`.
- Web stays a solid colour, which keeps screenshots and tests deterministic.

---

## 4. SF Symbols

### expo-symbols 58.0.4 (installed, in Expo Go) **[source]**
`SymbolView` props:
- `name: SFSymbol | { ios?: SFSymbol; android?: AndroidSymbol; web?: AndroidSymbol }`.
- `fallback?: ReactNode`.
- `type?: 'monochrome'|'hierarchical'|'palette'|'multicolor'`.
- `scale?: 'default'|'unspecified'|'small'|'medium'|'large'`.
- `weight?: SymbolWeight | { ios; android }`.
- `colors?: ColorValue|ColorValue[]`.
- `size?: number` (default 24).
- `tintColor?`.
- `resizeMode?`.
- `animationSpec?: { effect?: { type: 'bounce'|'pulse'|'scale'; wholeSymbol?; direction?: 'up'|'down' }; repeating?; repeatCount?; speed?; variableAnimationSpec?: {reversing,nonReversing,cumulative,iterative,hideInactiveLayers,dimInactiveLayers} }`.
- Also: `ViewProps`.

Behaviour:
- **iOS**: renders the native view. If the native view is missing or `name.ios` is undefined, it renders `fallback` (`SymbolView.ios.js`).
- **Android/web**: if `name` is a plain string or has no `android`/`web` key, it **renders `fallback`** (`SymbolView.js`).
- **Pitfall (web)**: the non-iOS `SymbolView` always calls `expo-font.loadAsync` for the **Material Symbols font (~974 KB TTF)** in an effect, even when it only renders the fallback.
  - → Do **not** render `SymbolView` on web. Use a platform file `Icon.ios.tsx` and keep `Icon.tsx` (MaterialCommunityIcons) for Android and web.

### Type-safe mapping, MaterialCommunityIcons stays the fallback **[tsc ✓ `04-icon.ios.tsx`]**
```tsx
// src/components/ui/Icon.ios.tsx   (Icon.tsx stays as today for Android + web)
import { SymbolView, type SFSymbol } from 'expo-symbols';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps } from 'react';
type MciName = ComponentProps<typeof MaterialCommunityIcons>['name'];
export const SF_FOR: Partial<Record<MciName, SFSymbol>> = {
  'map-outline': 'map', 'clock-outline': 'clock', 'cog-outline': 'gearshape',
  'crosshairs-gps': 'location', magnify: 'magnifyingglass',
};
export function Icon({ name, size = 22, color }: { name: MciName; size?: number; color: string }) {
  const sf = SF_FOR[name];
  const fallback = <MaterialCommunityIcons name={name} size={size} color={color} />;
  return sf ? <SymbolView name={sf} size={size} tintColor={color} weight="medium" fallback={fallback} /> : fallback;
}
```
- Misspelled SF names are compile errors; `sf-symbols-typescript` ships with expo-router.
- Keep the existing `Icon` props (`rawColor`, etc.) when you adapt this.

### Built into other packages
- expo-router: SF Symbols in `NativeTabs.Trigger.Icon sf`, `Stack.Toolbar.Button icon`, `Link.MenuAction icon` (all typed `SFSymbol`).
- **expo-image 58** (packed): `source="sf:star.fill"` (type `` `sf:${SFSymbol}` ``), style `color`/`fontSize`/`fontWeight`, and an `sfEffect` prop (`'bounce'`, `{effect, repeat, scope}`…) on iOS. **[source]** `expo-image/build/Image.types.d.ts`. Not needed if expo-symbols is used.

---

## 5. Haptics: expo-haptics ~58.0.7 (in Expo Go; not installed) **[source]** (packed 58.0.8)

- `selectionAsync(): Promise<void>`
- `impactAsync(style = ImpactFeedbackStyle.Medium)`, with `ImpactFeedbackStyle.{Light,Medium,Heavy,Soft,Rigid}`
- `notificationAsync(type = NotificationFeedbackType.Success)`, with `{Success,Warning,Error}`
- `performAndroidHapticsAsync(type: AndroidHaptics)` (Android only; enum `Confirm`, `Reject`, `Gesture_Start`, …, `Segment_Tick`, …)

Behaviour:
- A missing native method throws `UnavailabilityError`. On web this happens for `performAndroidHapticsAsync`.
- **Web**: `ExpoHaptics.web.js` uses `navigator.vibrate(pattern)`. On iOS Safari it falls back to clicking a hidden `<input type="checkbox" switch>` (coarse-pointer devices only). On desktop Chromium/Playwright it is a no-op that resolves.
- **iOS no-ops** (no error) under Low Power Mode, when system haptics are off, while the camera is active, and during dictation. **[doc]**
- Devices without a Taptic Engine: nothing happens, no error. **[doc]** (iOS 10+ Taptic devices listed)

### Thin wrapper **[tsc ✓ `05-haptics.ts`]**
```ts
import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
function fire(p: () => Promise<void>) {
  if (Platform.OS === 'web') return;      // silent and deterministic in Playwright
  p().catch(() => undefined);              // never let feedback break a flow
}
export const haptics = {
  selection: () => fire(Haptics.selectionAsync),
  light: () => fire(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  medium: () => fire(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)),
  success: () => fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  error: () => fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
```
- From a worklet, call it with `scheduleOnRN(haptics.light)` (react-native-worklets 0.13 exports `scheduleOnRN`, `scheduleOnUI`, `runOnUISync`). **[source]**

---

## 6. Reanimated 4.7.1 (installed, in Expo Go)

### What the project needs
- **No `babel.config.js`.** `babel-preset-expo` 58.0.24 adds the worklets plugin automatically when `react-native-worklets/plugin` resolves (`build/configs/expo.js` line ~104: "Automatically add worklets or reanimated plugin when package is installed"). **[source]**
- Peer range: react-native 0.86–0.88, worklets 0.13.x (`compatibility.json`). ✓ **[source]**
- The worklets Babel plugin also auto-workletizes the inline config callbacks of `usePanGesture`/`useTapGesture`/… (names found in `react-native-worklets/plugin/index.js`). **[source]**
- **Jest (verified by running it)**:
  - With the current config (`preset: jest-expo`), **any test that imports `react-native-reanimated` fails**: `TypeError: Cannot read properties of undefined (reading 'loadUnpackersWithCode')` in `NativeWorklets.native.ts`.
  - Today's tests only test logic and still pass, as long as no tested module imports Reanimated or gesture-handler.
  - The working configuration below was tested in a throw-away run: probe test plus **all 18 existing suites / 239 tests passed**. **[source + run]**
  ```jsonc
  // package.json "jest"
  "preset": "jest-expo",
  "resolver": "react-native-reanimated/jest/resolver",
  "setupFiles": ["<rootDir>/jest.setup.js", "react-native-gesture-handler/jestSetup.js"],
  "setupFilesAfterEnv": ["<rootDir>/jest.after-env.js"]
  ```
  ```js
  // jest.setup.js (add). RNGH 3 calls Worklets.getUIRuntimeHolder() at start-up; the Reanimated
  // resolver serves worklets' web build, where it throws asynchronously and kills Jest.
  jest.mock('react-native-worklets', () => ({ ...jest.requireActual('react-native-worklets'), getUIRuntimeHolder: () => ({}) }));
  // jest.after-env.js
  require('react-native-reanimated').setUpTests();
  ```
  - Without the `getUIRuntimeHolder` mock the run crashes with `[Worklets] getUIRuntimeHolder is not supported on web` (seen).
  - The RNGH docs also mention `react-native-gesture-handler/jest-setup/disableRootViewCheck.js`, but it is labelled 3.5.0 and is **not** in 3.3.0. Wrap rendered trees in `GestureHandlerRootView` instead.
- **Web**: Reanimated runs on react-native-web. CSS transitions/animations map to web CSS. **[doc]** (`guides/web-support.mdx`)
- Reanimated 4 needs the New Architecture. Expo Go and SDK 58 use it.

### `withSpring` config forms (v4) **[source]** (`lib/typescript/animation/spring/springConfigs.d.ts`)
`SpringConfig = { mass?, overshootClamping?, energyThreshold? /*default 6e-9*/, velocity?, reduceMotion? } & (one of)`:
- **physical**: `{ stiffness?, damping? }`
- **perceptual**: `{ duration?, dampingRatio?, clamp?: {min?, max?} }`

The two groups are **mutually exclusive** (a type error if mixed).
- In v4 the defaults are `mass 4 / damping 120 / stiffness 900` (`GentleSpringConfig`), or `duration 550 / dampingRatio 1`.
- Presets exported: `GentleSpringConfig(WithDuration)`, `SnappySpringConfig(WithDuration)`, `WigglySpringConfig(WithDuration)`, `Reanimated3DefaultSpringConfig(WithDuration)`.
- `duration` is *perceptual*: the actual time is ~1.5×.
- `restDisplacementThreshold`/`restSpeedThreshold` **no longer exist**; use `energyThreshold`.
- Expo skill values: settle `{duration:400,dampingRatio:1}`, sheet `{duration:300,dampingRatio:0.8,velocity}`. **[doc]**

### Layout animations **[source]**
- `entering`/`exiting` builders: `FadeIn`, `FadeInDown`, `SlideInDown`, `ZoomIn`, `BounceIn`, `Keyframe`, … with `.duration()`, `.springify()`, `.delay()`, `.reduceMotion()`.
- `layout={LinearTransition}` / `FadingTransition` / `SequencedTransition` / `CurvedTransition` / `JumpingTransition` / `EntryExitTransition`.
- `LayoutAnimationConfig` (skip entering/exiting on first mount).
- Skill rule: no `entering` on virtualized list rows (use `itemLayoutAnimation`).

### CSS transitions / animations (v4) **[source][doc]**
Style keys on any `Animated.*` component:
- `transitionProperty: 'all' | 'none' | keyof Style | (…)[]`
- `transitionDuration`, `transitionDelay` (ms number or `'200ms'`)
- `transitionTimingFunction` (use `cubicBezier(…)`, `linear`, `steps` from `react-native-reanimated`; skill: raw `'cubic-bezier()'` strings are rejected)
- `transitionBehavior: 'normal' | 'allow-discrete'`
- shorthand `transition`
- callbacks `onCSSTransitionRun/Start/End/Cancel`

Also:
- CSS animations: `animationName` (keyframes object or `css.keyframes(...)`), `animationDuration`, `animationIterationCount`, ….
- **Pseudo selectors** in 4.7.1 types: `backgroundColor: { default: '#x', ':active': '#y' }`. Native keys: `:hover`, `:active`, `:active-deepest`, `:focus`, `:focus-within` (`css/types/pseudo.d.ts`). **[source]** Device behaviour **[UNVERIFIED]**.
- **When to prefer CSS**: state-driven changes (selected chip, toggle, colour, press scale). Use shared values + `useAnimatedStyle` for gesture- or scroll-driven motion. CSS transitions ignore shared-value changes; they react to re-renders. **[doc]**

```tsx
// [tsc ✓ 07-reanimated-misc.tsx]
<Animated.View style={{
  backgroundColor: selected ? colors.primary : colors.surfaceAlt,
  transform: [{ scale: selected ? 1 : 0.97 }],
  transitionProperty: ['backgroundColor', 'transform'],
  transitionDuration: 150,
  transitionTimingFunction: cubicBezier(0.23, 1, 0.32, 1),
}} />
```

### Reduced motion **[source]**
- `useReducedMotion(): boolean` gives the value **at app start**. It does not re-render on change.
- `ReduceMotion.System | Always | Never` can be passed per animation (`reduceMotion` key, layout builders `.reduceMotion()`).
- `<ReducedMotionConfig mode={ReduceMotion.Never}/>` overrides globally.
- For live changes, use `AccessibilityInfo.addEventListener('reduceMotionChanged', …)`.

### Keyboard
- **`useAnimatedKeyboard` is `@deprecated`**: "Please use `react-native-keyboard-controller` instead" (`hook/useAnimatedKeyboard.d.ts`). **[source]** → §10.

### React Compiler (on in app.json)
- Use `sv.get()` / `sv.set(v | fn)`, not `.value`. `SharedValue` has `get()`, `set()`, `modify()` (`commonTypes.d.ts`). The docs say `get`/`set` are "compliant with the React Compiler". **[source][doc]**
- Never read or write shared values during render.
- `runOnJS` is still exported, but prefer `scheduleOnRN(fn, ...args)` from `react-native-worklets`.
- Callbacks passed by reference, or wrapped in `useCallback`, need an explicit `'worklet'` directive. **[doc]** (RNGH reanimated-interactions)
- Known noise: since Reanimated 4.6, passing dependency arrays to Reanimated hooks on native logs a warning ("Dependencies should only be used on the web"). Do not pass them. **[issue]** gorhom#2785

### Performance rules **[doc]** (`guides/performance.md`)
- Animate `transform`/`opacity`, not layout props.
- Do not read shared values on the JavaScript thread.
- At most ~500 animated components on iOS.
- Use `Animated.Text` with a shared value instead of re-rendering text.
- Memoize gestures (automatic with React Compiler).
- 120 fps needs `CADisableMinimumFrameDurationOnPhone`; whether Expo Go sets it is **[UNVERIFIED]**.
- Static feature flags (e.g. `IOS_SYNCHRONOUSLY_UPDATE_UI_PROPS`) **cannot be set in Expo Go**.
- Judge feel in a release build; Expo Go is a dev JavaScript runtime.

---

## 7. Gesture Handler 3.3.0 (installed, in Expo Go)

- **The v2 builder API still exists but is deprecated**:
  - `Gesture` is exported as `GestureObjects` with `@deprecated Gesture builder API is deprecated and will be removed in a future version… migrate to the new, hook-based API` (`lib/typescript/handlers/gestures/gestureObjects.d.ts`).
  - `GestureDetector` accepts both. For a legacy gesture it renders the old detector (`lib/module/v3/detectors/GestureDetector.js`). **[source]**
  - **Relations between hook gestures and builder gestures are not possible.** **[doc]** (upgrading-to-3)
- Renamed legacy exports: `ScrollView`/`FlatList`/`Switch`/`TextInput`/`RefreshControl`/`Pressable`/buttons now refer to the **v3** components. The old ones are `LegacyScrollView`, `LegacyPressable`, …, and `createNativeWrapper` is now `legacy_createNativeWrapper`. **[source]** (`lib/typescript/index.d.ts`)
- **Hook API**:
  - Hooks: `usePanGesture(config)`, `useTapGesture`, `useLongPressGesture`, `useFlingGesture`, `usePinchGesture`, `useRotationGesture`, `useHoverGesture`, `useNativeGesture`, `useManualGesture`.
  - Composition: `useSimultaneousGestures`, `useExclusiveGestures`, `useCompetingGestures`.
  - Callbacks: `onBegin`, `onActivate` (was `onStart`), `onUpdate` (includes `change*`; `onChange` removed), `onDeactivate` (was `onEnd`; `event.canceled` replaces `success`), `onFinalize`, `onTouches*`.
  - Config: `enabled`, `hitSlop`, `runOnJS`, `shouldCancelWhenOutside`, `manualActivation`, `simultaneousWith`, `requireToFail`, `block`, plus gesture-specific keys (`activeOffsetY`, `failOffsetX`, `minDistance`, …). Config values may be `SharedValue`s.
  - Events are flat: `e.translationY`, `e.velocityY`, `e.absoluteX` (`v3/types/*.d.ts`). **[source]**
- `GestureDetector` is a **host view** in v3. If a gesture must survive reordering, use `InterceptingGestureDetector` + `VirtualGestureDetector`. **[doc]**
- **`GestureHandlerRootView` is required and expo-router does not add it** (no reference in `expo-router/build` outside its JavaScript stack). In `__DEV__` on native, v3 `GestureDetector` **throws** "GestureDetector must be used as a descendant of GestureHandlerRootView" (`useEnsureGestureHandlerRootView.js`). → Wrap the root `_layout.tsx` content in `<GestureHandlerRootView style={{ flex: 1 }}>`. **[source]**
- `Pressable` from RNGH (v3) is a drop-in replacement for RN `Pressable`. The Reanimated docs recommend it when sync UI-props flags are on. **[doc]**
- `Touchable` is the new unified button. **[doc]**
- **Web**: supported (`HostGestureDetector.web`, `RNGestureHandlerModule.web`). Pointer events work, so Playwright mouse drags drive pans (sheet drag behaviour on web **[UNVERIFIED]**).

---

## 8. Bottom sheet over the map

### @gorhom/bottom-sheet 5.2.14: verdict **not recommended**
Findings:
- **[source]** It uses only the v2 builder API (`Gesture`, `GestureDetector`, `State`, `TextInput`/touchables from RNGH) and v2 type names (`SimultaneousGesture`, `PanGestureHandlerEventPayload`).
  - At runtime these still exist in RNGH 3.3: the legacy detector path is kept, and the type mismatches are hidden by `skipLibCheck`.
  - `TextInput` from RNGH is now the v3 component.
- **[issue] #2785** (opened Oct 2026): exactly our stack (5.2.14, RN 0.88.0, Expo 58.0.14, Reanimated 4.7.1, worklets 0.13.0, RNGH 3.3.0). "Sheets work correctly", but **continuous warnings** come from 28 hook call sites passing dependency arrays. App code cannot silence them. **No maintainer response; no commits on master since 5.2.14.**
- **[issue] #2799** (Nov 2026; Reanimated 4.7.1 + RNGH 3.3.0, iOS and web): the default spring uses `restDisplacementThreshold`/`restSpeedThreshold`, which Reanimated 4 removed.
  - The sheet "settles" visually at ~450 ms but `onChange`/`onClose` fire at ~680 ms, and the backdrop swallows taps meanwhile.
  - Workaround: pass `animationConfigs` with `energyThreshold: 1e-5`. Keyboard moves are still affected.
- The README says v5 is "written with Reanimated v3 & Gesture Handler v2". The peer range `>=2.16.1` is simply unbounded.
- `jest-expo`'s `transformIgnorePatterns` does not include `@gorhom` (`jest-expo/jest-preset.js`), so a component test would need it added.
- Web: claims support (README). On web there is no "tap the handle to change snap" behaviour; only drag or `ref.snapToIndex()`.
- It type-checks (with `skipLibCheck`) for the API below **[tsc ✓ `12-gorhom.tsx`]**: `snapPoints={[120,'45%','90%']}`, `animatedPosition`, `animatedIndex`, `keyboardBehavior="extend"`, `keyboardBlurBehavior="restore"`, `BottomSheetFlatList`, `BottomSheetTextInput`, `enablePanDownToClose={false}`.

**Conclusion**: it works today, but it targets older majors of both dependencies, is unmaintained, spams the logs and has delayed callbacks. Use a **small custom sheet** instead (below). It is ~120 lines, fully testable on web, and uses only the current RNGH 3 hook API and Reanimated 4.

### Other options checked
- `@expo/ui` `BottomSheet` (universal) / `@expo/ui/community/bottom-sheet` (gorhom-compatible drop-in):
  - On iOS it is a SwiftUI **modal sheet** (`presentationDetents`, `interactiveDismissDisabled`). It does **not** set background interaction, so the map behind is not usable.
  - There is no real `animatedPosition`.
  - On web it is an HTML `<dialog>`. **[source]** (`build/community/bottom-sheet/BottomSheet.{ios,}.js`)
  - Good for modal pickers; not for a persistent map sheet.
- SwiftUI `BottomSheet` from `@expo/ui/swift-ui` with the `presentationBackgroundInteraction({type:'enabledUpThrough', detent})` + `interactiveDismissDisabled()` modifiers:
  - This is the real Apple-Maps behaviour, iOS only.
  - RN content needs `RNHostView`. Floating buttons cannot follow it frame by frame.
  - **[UNVERIFIED]**. Worth a spike later, not now.
- `formSheet` + `sheetLargestUndimmedDetentIndex` (§2): native, but it covers the tab bar and is a separate route.

### Custom sheet skeleton (RNGH 3 hooks + Reanimated 4) **[tsc ✓ `06-map-sheet.tsx`]**
Design:
- Pan **only on the header/handle**, so the list scrolls normally and the map is never blocked above the sheet.
- Three snap heights. React state `index` is the source of truth.
- Tapping the handle cycles the snap points. This gives an accessible `adjustable` role, and Playwright can just click `testID="…-handle"`.
- The visible height is exposed as a SharedValue so floating buttons move on the UI thread.

```tsx
import { useEffect, type ReactNode } from 'react';
import { Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import Animated, { ReduceMotion, interpolate, useAnimatedReaction, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from 'react-native-reanimated';
import { GestureDetector, usePanGesture } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';

export type SnapHeights = readonly [number, number, number];   // visible px: collapsed, half, full
const SPRING = { duration: 300, dampingRatio: 0.85, reduceMotion: ReduceMotion.System } as const;

function nearestIndex(heights: SnapHeights, projected: number): number {
  'worklet';
  let best = 0;
  for (let i = 1; i < heights.length; i++) if (Math.abs(heights[i] - projected) < Math.abs(heights[best] - projected)) best = i;
  return best;
}

export function MapSheet({ snapHeights, index, onIndexChange, visibleHeight, header, children, testID }: {
  snapHeights: SnapHeights; index: number; onIndexChange: (i: number) => void;
  visibleHeight?: SharedValue<number>; header: ReactNode; children: ReactNode; testID?: string;
}) {
  const { height: windowHeight } = useWindowDimensions();
  const maxH = snapHeights[2];
  const translateY = useSharedValue(maxH - snapHeights[index]);     // 0 = fully open
  const start = useSharedValue(0);
  const internal = useSharedValue(snapHeights[index]);
  const height = visibleHeight ?? internal;

  useEffect(() => { translateY.set(withSpring(maxH - snapHeights[index], SPRING)); }, [index, maxH, snapHeights, translateY]);
  useAnimatedReaction(() => maxH - translateY.get(), (h) => height.set(h));

  const pan = usePanGesture({
    activeOffsetY: [-8, 8],
    onBegin: () => { start.set(translateY.get()); },
    onUpdate: (e) => {
      const next = start.get() + e.translationY, min = 0, max = maxH - snapHeights[0];
      translateY.set(next < min ? min + (next - min) * 0.3 : next > max ? max + (next - max) * 0.3 : next); // rubber band
    },
    onDeactivate: (e) => {
      const target = nearestIndex(snapHeights, maxH - (translateY.get() + e.velocityY * 0.15)); // velocity projection
      translateY.set(withSpring(maxH - snapHeights[target], { ...SPRING, velocity: e.velocityY }));
      scheduleOnRN(onIndexChange, target);           // once, at the end, never per frame
    },
  });

  const sheetStyle = useAnimatedStyle(() => ({ transform: [{ translateY: translateY.get() }] }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: interpolate(height.get(), [snapHeights[1], snapHeights[2]], [0, 0.25], 'clamp') }));

  return (
    <>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: 'black' }, backdropStyle]} />
      <Animated.View testID={testID} style={[styles.sheet, { height: maxH, top: windowHeight - maxH }, sheetStyle]}>
        <GestureDetector gesture={pan}>
          <Pressable
            accessibilityRole="adjustable" accessibilityValue={{ min: 0, max: 2, now: index }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={(e) => onIndexChange(Math.max(0, Math.min(2, index + (e.nativeEvent.actionName === 'increment' ? 1 : -1))))}
            onPress={() => onIndexChange(index === 2 ? 0 : index + 1)}
            testID={testID ? `${testID}-handle` : undefined}>
            <View style={styles.grabber} />
            {header}
          </Pressable>
        </GestureDetector>
        <View style={{ flex: 1 }}>{children}</View>
      </Animated.View>
    </>
  );
}
const styles = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, borderTopLeftRadius: 16, borderTopRightRadius: 16, borderCurve: 'continuous', backgroundColor: 'white', boxShadow: '0 -2px 12px rgba(0,0,0,0.12)' },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, marginTop: 6, backgroundColor: 'rgba(60,60,67,0.3)' },
});

// Floating buttons follow the sheet on the UI thread:
export function FloatingButtons({ sheetHeight, children }: { sheetHeight: SharedValue<number>; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: -Math.min(sheetHeight.get(), 400) }] }));
  return <Animated.View style={[{ position: 'absolute', right: 16, bottom: 16 }, style]}>{children}</Animated.View>;
}
```
Notes:
- **Touches to the map**: the sheet is a sibling *above* the map and covers only its own rectangle. Above it, touches reach the map. The backdrop has `pointerEvents="none"`. If the dimmed state should block the map, make it a `Pressable` that collapses the sheet instead.
- The list inside: a plain `FlatList` in the body. It scrolls independently because the pan sits only on the header.
  - Drag-to-collapse from the list top is deliberately not implemented. That keeps it simple and avoids gesture conflicts.
  - If wanted later: `useNativeGesture` on the list + `simultaneousWith`. **[UNVERIFIED]**
- **Keyboard with a search field in the header**: on focus, call `onIndexChange(2)` (expand) and use `KeyboardStickyView`/`useReanimatedKeyboardAnimation` from keyboard-controller to lift content (§10).
- `Pressable` inside the pan detector: a tap is a press; a pan activates after 8 px and cancels the press (RNGH `cancelsJSResponder` default). Feel **[UNVERIFIED on device]**.
- Pass a **stable** `snapHeights` (memoised, e.g. `[collapsed, windowHeight*0.45, windowHeight - insets.top - 8]`) so the effect does not re-fire.
- **Playwright**: click `[data-testid="places-sheet-handle"]` to step 0→1→2→0. Assert on the rendered list or on `aria-valuenow` (RN Web maps `accessibilityValue.now` to `aria-valuenow`; **[UNVERIFIED]**: check the exported DOM). A mouse drag (`page.mouse.down/move/up`) also exercises the RNGH web pan.
- Haptics: in `onDeactivate`, `scheduleOnRN(haptics.light)` when `target !== index`.

---

## 9. Native Apple map: react-native-maps 1.29.11

Packed source: `DL/pkgs/react-native-maps/package/src`. Map component **[tsc ✓ `08-map.ios.tsx`]**.

### Platform / Expo Go
- **iOS, Expo Go**: ✓. Apple Maps (default provider), **no API key**. Expo Go has only the `Maps` subspec, so **`provider={PROVIDER_GOOGLE}` is unavailable on iOS in Expo Go**. **[source]** (Podfile.lock)
- **Android**: always Google Maps. It needs an `android.config.googleMaps.apiKey` from Google Cloud (SHA-1 restricted) for store builds. Expo Go "requires no additional setup" for testing, but a release does. **[doc]** (`sdk/map-view.mdx`). → Keep the Leaflet WebView map on Android, as planned.
- **Web**: `MapView.web.ts` exports react-native-web's `UnimplementedView`. Other modules call `codegenNativeComponent`. → **Never import react-native-maps on web**. Put it in `PlacesMap.ios.tsx`; keep `PlacesMap.web.tsx` (iframe) and `PlacesMap.tsx` (WebView, Android). **[source]**
- **Missing native module**: `specs/NativeAirMapsModule.ts` calls `TurboModuleRegistry.getEnforcing('RNMapsAirModule')`, which **throws at import time**.
  - Detect without crashing: `TurboModuleRegistry.get('RNMapsAirModule') != null`.
  - Then lazy-`require('react-native-maps')` behind that check, or simply rely on Expo Go / dev builds including it after `npx expo install`.

### Props / methods for the contract (`src/MapView.tsx`, `MapMarker.tsx`, `MapView.types.ts`, `sharedTypes.ts`) **[source]**

| Need | API |
|---|---|
| Initial centre + zoom | `initialRegion: Region` (`{latitude, longitude, latitudeDelta, longitudeDelta}`) or `initialCamera: Camera` (`{center, heading, pitch, altitude?/*Apple*/, zoom?/*Google only*/}`) |
| Markers | `<Marker identifier coordinate title description pinColor image icon anchor centerOffset zIndex opacity displayPriority('required'\|'high'\|'low', Apple) titleVisibility/subtitleVisibility('hidden'\|'adaptive'\|'visible', Apple) useLegacyPinView stopPropagation(Apple) onPress onSelect onDeselect tracksViewChanges/>` |
| Selected marker | change `pinColor` + `zIndex` + `displayPriority='required'` |
| User dot | `showsUserLocation`, `followsUserLocation`, `userLocationAnnotationTitle`, `onUserLocationChange` (the app already asks permission via expo-location) |
| Non-interactive preview | `scrollEnabled={false} zoomEnabled={false} rotateEnabled={false} pitchEnabled={false}` (+ `pointerEvents="none"` on a wrapper) |
| Light/dark | `userInterfaceStyle: 'light' \| 'dark'` (iOS) |
| Callbacks | `onMapReady`, `onMapLoaded`, `onRegionChangeStart/onRegionChange/onRegionChangeComplete(region, {isGesture?})`, `onPress(e: {nativeEvent:{coordinate, position}})`, `onLongPress`, `onMarkerPress(e: {nativeEvent:{id, coordinate}})`, `onPanDrag`, `onDoublePress` |
| Imperative | `animateToRegion(region, ms=500)`, `animateCamera(camera, {duration})`, `setCamera`, `fitToCoordinates(coords, {edgePadding, animated})`, `fitToSuppliedMarkers(ids, opts)`, `getCamera()`, `getMapBoundaries()`, `boundingBoxForRegion(region)` (sync), `pointForCoordinate`, `coordinateForPoint` |
| Apple logo / legal over a sheet | `mapPadding: EdgePadding` (moves the logical centre and controls), `legalLabelInsets: EdgePadding` (Apple), **`appleLogoInsets`** (Apple, new) |
| Other | `showsPointsOfInterests`, `pointsOfInterestFilter`, `showsCompass`, `showsScale`, `minZoomLevel`/`maxZoomLevel`, `cameraZoomRange` (Apple), `mapType` |

- **Pick mode** (fixed centre pin): an absolutely centred `View` over the map (`pointerEvents="none"`). Read the centre from `onRegionChangeComplete(region)`. With `mapPadding.bottom` set, the visual centre shifts; place the pin in the padded centre accordingly. **[UNVERIFIED offset maths on device]**
- `flyTo` = `animateToRegion({...center, ...zoomToDeltas(zoom)})`. `fitBounds` = `fitToCoordinates([sw, ne], { edgePadding })`.

### Zoom ⇄ deltas (Web Mercator, 256 px tiles; same scale as Leaflet)
```ts
lonDelta = 360 / 2**zoom * (widthPx / 256)
latDelta ≈ lonDelta * (heightPx / widthPx) * cos(lat·π/180)   // approximation, fine at city scale
zoom     = log2(360 * (widthPx / 256) / region.longitudeDelta)
bounds   = { south: lat - latΔ/2, north: lat + latΔ/2, west: lon - lonΔ/2, east: lon + lonΔ/2 }
```
- These formulas are an approximation **[UNVERIFIED against MapKit]**; Apple's camera uses `altitude`, not zoom.
- Use the same helpers both ways and keep them as pure tested functions (like `bridge-core.ts`).

### Markers for ~300 places, clustering
- **No clustering in react-native-maps** (no `clusteringIdentifier`; grep of src and ios found nothing). **[source]**
- MapKit collision handling via `displayPriority` hides overlapping lower-priority pins natively. Use `'high'` for normal pins and `'required'` for the selected one.
- **Fast path**: default markers with `pinColor` (MKMarkerAnnotationView balloons) and **no children**. `tracksViewChanges` is documented as *"iOS: Google Maps only"*, so it does nothing for Apple custom views. Custom child views are real UIViews per marker; avoid them for 300 markers. **[source]** (MapMarker docs; performance claim **[UNVERIFIED on device]**)
- Memoise each marker (`memo`) and keep stable keys.
- JavaScript clustering (supercluster): only worth it if a city view shows >~500 pins. The app already snaps requests to a grid. Start with `displayPriority`.
- **Known issues**: searches found older iOS custom-marker crashes and positioning issues under the new architecture (#4802, "RN 0.76 markers not displaying"). **Nothing specific to 1.29.x was found** **[UNVERIFIED]**. The README requires RN ≥ 0.81.1 for Fabric (1.26.1+). ✓
- **Jest**: jest-expo mocks only old `AIRMap*` managers (`jest-expo/src/preset/moduleMocks/thirdPartyModules.js`), and the TurboModule `getEnforcing` would throw. Keep the map in `*.ios.tsx` files that logic tests do not import, or `jest.mock('react-native-maps', …)` manually. **[UNVERIFIED]** (not installed, not run)

### expo-maps (AppleMaps.View) comparison **[source][doc]**
- iOS 17+; tap callbacks and selection need **iOS 18+**.
- Data-driven props: `markers=[{id, coordinates, title, systemImage, tintColor}]`, `annotations`, `cameraPosition {coordinates, zoom}`, `onMapClick`, `onMarkerClick`, `onCameraMove {coordinates, zoom, tilt…}`, `ref.setCameraPosition`, `selectMarker`.
- Missing: **no long press, no map padding / legal insets, no gesture-disabling flags, no fit-to-bounds** (grep of `apple/AppleMaps.types.d.ts`).
- The ExpoMaps pod is in Expo Go, but the doc page's `platforms` list omits `expo-go` (react-native-maps lists it).
- **Recommendation: react-native-maps 1.29.11 with the default Apple provider on iOS.**

### 2026-11-27 — first look on a real iPhone, and what the native code says
What the device showed (Expo Go, iOS 26, 430 × 932 pt, dark mode, one screenshot of the map tab):
- Apple's logo and "Legal" floated ≈ 91 pt above the sheet's top edge (sheet at half height, ≈ 419 pt covered; floating tab bar ≈ 82 pt high), over the map's own labels.
- Apple's points of interest (shops, cinemas, a warehouse store, landmark badges) crowded the map.
- The app's place was MapKit's purple default balloon, not the app's pin.

What react-native-maps 1.29.11's native code says (`ios/AirMaps`) **[source]**:
- `AIRMap setMapPadding:` only sets `layoutMargins`. UIKit adds the view's safe area to the layout margins (`insetsLayoutMarginsFromSafeArea`, untouched by the library), so a full-screen map's bars were counted twice when `mapPadding.bottom` already included the tab bar: the screenshot matches (419 + 83). The app now passes `systemBars` and gives MapKit only `max(0, covered − bars.bottom)`; where MapKit draws its centre is modelled and measured per map with `pointForCoordinate` (`region.ts`, `apple-core.ts`). **[UNVERIFIED on device until the owner looks again]**
- `setPointsOfInterestFilter:` maps camelCase strings to `MKPointOfInterestCategory*` (`getCategoriesFromStrings:`); an unknown string is logged and skipped, a list with no known string changes nothing. On iOS 16+ it copies `preferredConfiguration` (set from `mapType` just before, in the same props pass) and replaces its filter. `handleMemoryWarning` toggles `mapType`, which may drop the filter after a memory warning.
- Marker `image` (Fabric `RNMapsMarkerView`): only `image.uri` is used; `AIRMapMarker setImageSrc:` loads it through RCTImageLoader with `size: self.bounds.size` (zero the first time), `scale: RCTScreenScale()`, `clipped`, `center` — the PNG is decoded at the screen's scale, and a new image is fitted into the box of the one it replaces (so normal and selected images must share one canvas). expo-asset picks the file of the screen's scale (`selectAssetSource`). With an image and no child the marker is its own `MKAnnotationView`: the image is centred on the coordinate, `centerOffset` moves it (`anchor` is Google-only), `zIndex` and `displayPriority` are applied to it live. A `title` or `description` opens the library's callout bubble on selection (`shouldShowCalloutView`), and the Fabric marker has no other way to give VoiceOver a label. Taps go through the marker's own recogniser (`_handleTap` → `onMarkerPress`, then `selectAnnotation`).

---

## 10. Keyboard: react-native-keyboard-controller 1.22.7 (in Expo Go; not installed) **[source]**

- **`KeyboardProvider`** (must wrap the app): props `statusBarTranslucent?`, `navigationBarTranslucent?`, `preserveEdgeToEdge?`, `enabled?`.
- **`KeyboardAwareScrollView`**: `ScrollViewProps & { bottomOffset?, disableScrollOnKeyboardHide?, enabled?, extraKeyboardSpace?, mode?: 'insets'|'layout', ScrollViewComponent? }`; ref `assureFocusedInputVisible()`.
- **`KeyboardStickyView`**: `ViewProps & { offset?: {closed?, opened?}, enabled? }`.
- **`KeyboardToolbar`**: prev/next/done bar.
- Also: `KeyboardAvoidingView` (drop-in), `KeyboardChatScrollView`, `OverKeyboardView`, `KeyboardExtender`, `KeyboardController.dismiss()`, hooks `useKeyboardAnimation` / `useReanimatedKeyboardAnimation` / `useReanimatedFocusedInput`.
- Peer: reanimated ≥ 3. ✓
- **Web**: there are no web files. The non-native `bindings.ts` is a **no-op stub** (NOOP module, empty emitters). Components render as plain (Reanimated) ScrollView/View. Browsers handle their own keyboard. Expected to be harmless on web **[UNVERIFIED: run e2e]**. Expo docs list platforms `android, ios, expo-go` (no web).
- **Jest**: `jest.mock('react-native-keyboard-controller', () => require('react-native-keyboard-controller/jest'));` (the package ships `jest/index.js`).
- **Versus the hand-made `AboveKeyboard`** (`src/components/ui/Screen.tsx`): it measures `measureInWindow` and feeds RN `KeyboardAvoidingView` an offset. That works, but it animates with the JavaScript keyboard events. `KeyboardAwareScrollView` scrolls exactly to the focused input on the UI thread, frame-synced, on both platforms. → Replace `AboveKeyboard`+`ScrollView` with `KeyboardAwareScrollView bottomOffset` and the footer with `KeyboardStickyView` **[tsc ✓ `09-keyboard.tsx`]**:
```tsx
<KeyboardAwareScrollView bottomOffset={24} keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic">…</KeyboardAwareScrollView>
<KeyboardStickyView offset={{ closed: 0, opened: 8 }}><View>{footer}</View></KeyboardStickyView>
```
- Keep the `Platform.OS === 'web'` early return in your wrapper so the web DOM stays exactly as today.

---

## 11. @expo/ui 58.0.27 (installed, in Expo Go as ExpoUI 58.0.29)

Exports **[source]** (`package.json` exports, `build/`):
- `@expo/ui` (**universal**, iOS SwiftUI / Android Compose / **web DOM**): `Host`, `Column`, `Row`, `Text`, `Button`, `ScrollView`, `Switch`, `Slider`, `Checkbox`, `BottomSheet`, `Collapsible`, `FieldGroup`, `Icon`, `List`, `ListItem`, `Picker` (+`Picker.Item`), `RNHostView`, `Spacer`, `TextInput`, state hooks.
- `@expo/ui/swift-ui` (iOS only; **crashes if imported on other platforms**): `Host`, `BottomSheet`, `Button`, `ContextMenu`, `Menu`, `Picker`, `Toggle`, `Slider`, `Gauge`, `Form`, `Section`, `List`, `DatePicker`, `ColorPicker`, `ProgressView`, `Label`, `LabeledContent`, `GlassEffectContainer`, `Popover`, `ShareLink`, `SwipeActions`, `Stepper`, `TextField`, `SecureField`, `Chart`, `NavigationStack`, `TabView`, `Toolbar`, … plus `modifiers` (`presentationDetents`, `presentationBackgroundInteraction`, `interactiveDismissDisabled`, `glassEffect`, …).
- `@expo/ui/jetpack-compose`: Android only.
- Drop-ins under `@expo/ui/community/…`: `bottom-sheet` (gorhom API), `segmented-control`, `picker`, `slider`, `datetime-picker`, `menu`, `masked-view`, `pager-view`.
  - Each has a JavaScript/web default implementation; e.g. segmented-control's is vendored from the RNC package.

Constraints:
- Every tree must be inside `Host` from `@expo/ui` (root), never from the sub-packages. **[doc]**
- `Host` props: `matchContents?: boolean | {vertical?, horizontal?}`, `useViewportSizeMeasurement`, `onLayoutContent`, `colorScheme`, `seedColor`, `ignoreSafeArea`, `layoutDirection`, `style`. Without `matchContents` or an explicit size, a Host has no intrinsic size.
- On web, `Host` renders a plain `View`.
- `List` is not virtualized: use it for settings-style groups only.

Worth using here (low risk, real native feel) **[tsc ✓ `11-expo-ui.tsx`, `13-expo-ui-seg.tsx`]**:
- **Settings screen**: universal `Switch`, `Picker appearance="menu"` (calculation method, theme). Keep the existing JavaScript components on web if the Playwright selectors depend on them; universal components emit their own web DOM (`<input>`-based Switch).
- **Segmented control**: `@expo/ui/community/segmented-control` (same props as RNC) as an alternative to the RNC package (§13).
- **Modal pickers/sheets** (e.g. "choose a city"): universal `BottomSheet {isPresented, onDismiss, snapPoints: ('half'|'full'|{fraction}|{height})[]}`.
- **Avoid for now**: SwiftUI `BottomSheet` as the map sheet (§8), `Chart`, `NavigationStack`.

---

## 12. Style-level native touches (RN 0.88) **[source]** (`NM/react-native/types_generated/...`)

- `borderCurve: 'circular' | 'continuous'` (iOS squircle; ignored elsewhere). Use `'continuous'` on every rounded rect except capsules.
- `boxShadow: string | BoxShadowValue[]` (inset supported). Replaces `shadow*`/`elevation`. Works on web.
- `filter: string | FilterFunction[]`: brightness, blur, contrast, grayscale, hueRotate, invert, opacity, saturate, sepia, dropShadow. The iOS view handles them in `RCTViewComponentView.mm`.
- `mixBlendMode`, `isolation`.
- **`backgroundImage`** (now non-experimental) **and** `experimental_backgroundImage`: `string | BackgroundImageValue[]` with `linear-gradient(...)` / `radial-gradient(...)`. Also `backgroundSize`, `backgroundRepeat` (+ `experimental_` aliases).
- `PlatformColor('systemBackground', …)`, `DynamicColorIOS({light, dark, highContrastLight?, highContrastDark?})`.
  - expo-router exports **`Color`**: `Color.ios.label`, `Color.android.dynamic.onSurface`, … (`build/color/index.d.ts`). Wrap it in `Platform.select({ios, android, default:'#hex'})` (skill pattern).
  - Do not pass these opaque colours into Reanimated styles.
- `fontVariant: ['tabular-nums']` for prayer-time countdowns.
- **System rounded font**: `fontFamily: 'ui-rounded'` → `UIFontDescriptorSystemDesignRounded`. Also `'system-ui'`, `'ui-serif'`, `'ui-monospace'` (`RCTFontUtils.mm` lines 375–382). iOS only; on web the CSS generic `ui-rounded` works in Safari and falls back elsewhere.
- Dynamic Type:
  - `allowFontScaling` (default true), `maxFontSizeMultiplier` (cap, e.g. 1.6 on dense rows).
  - iOS `dynamicTypeRamp: 'caption2'|'caption1'|'footnote'|'subheadline'|'callout'|'body'|'headline'|'title3'|'title2'|'title1'|'largeTitle'` (`TextProps.d.ts`) makes custom sizes scale like the system style.
- `AccessibilityInfo`: `isReduceMotionEnabled()`, `isReduceTransparencyEnabled()` (iOS), `prefersCrossFadeTransitions()` (iOS); events `reduceMotionChanged`, `reduceTransparencyChanged` (iOS).
- `StyleSheet.hairlineWidth` for list separators only.

---

## 13. Native controls

- **@react-native-segmented-control/segmented-control 2.5.7** (in Expo Go; not installed):
  - Props `values: string[]`, `selectedIndex`, `onChange(e: {nativeEvent:{value, selectedSegmentIndex}})`, `onValueChange(value)`, `enabled`, `momentary`, `tintColor`, `backgroundColor`, `appearance`, `fontStyle`, `activeFontStyle`.
  - iOS: native `UISegmentedControl` (`SegmentedControl.ios.js`). Others: the JavaScript implementation (`SegmentedControl.js`).
  - **Its typings do not compile as JSX under RN 0.88 + TS 6** (`'SegmentedControl' cannot be used as a JSX component`; class mixin with `NativeMethods`). Workaround **[tsc ✓ `10-segmented.ios.tsx`]**:
    ```tsx
    import RNCSegmentedControl, { type SegmentedControlProps } from '@react-native-segmented-control/segmented-control';
    const SegmentedControl = RNCSegmentedControl as unknown as ComponentType<SegmentedControlProps>;
    ```
  - Or use `@expo/ui/community/segmented-control` (already installed, types fine).
  - Put the native one in `SegmentedControl.ios.tsx` and keep today's accessible JavaScript `SegmentedControl.tsx` for web and Android (Playwright).
- RN `Switch`: native UISwitch with built-in haptics; props `value`, `onValueChange`, `trackColor`, `thumbColor`, `ios_backgroundColor` (`onTintColor` deprecated).
- `RefreshControl`: native pull-to-refresh on `ScrollView`/`FlatList`.
- `ActionSheetIOS.showActionSheetWithOptions({options, cancelButtonIndex, destructiveButtonIndex, title, message, tintColor, …}, cb)` and `showShareActionSheetWithOptions` (iOS only).
- Context menus:
  - `Link.Menu` (navigation items, iOS).
  - `Stack.Toolbar.Menu` (header).
  - `@expo/ui/swift-ui` `ContextMenu` / `Menu`, or `@expo/ui/community/menu` (`MenuView`, react-native-menu API) for non-link elements.

---

## 14. What Expo's official skills tell agents (checklist)

Sources: `expo/skills@main/plugins/expo/skills/{expo-native-ui,expo-animation,expo-design-system,expo-router,expo-ui}` (copies in `DL/expo-skills/`). **[doc]** Where they conflict with SDK 58 source, that is noted.

**Navigation (expo-router)**
- Use `NativeTabs` for the tab bar. ⚠ The skills import `expo-router/unstable-native-tabs`; on SDK 58 use `expo-router/native-tabs`.
- Nest a `<Stack>` in each tab for headers.
- "ALWAYS use a navigation stack title instead of a custom text element"; never `headerShown:false` plus a hand-rolled header.
- Use `headerLargeTitleEnabled` (not `headerLargeTitle`) and `headerBackButtonDisplayMode: 'minimal'`.
- Prefer `Stack.SearchBar`.
- Use `Link.Preview` / `Link.Menu` frequently (iOS).
- Sheets: `presentation:'formSheet'` + `sheetAllowedDetents` + `sheetGrabberVisible`. `contentStyle:{backgroundColor:'transparent'}` gives glass on iOS 26. `sheetLargestUndimmedDetentIndex` keeps a map interactive.
- Never import `@react-navigation/*` directly; use `expo-router/react-navigation`.

**Layout and safe areas (expo-native-ui)**
- "Use `<ScrollView contentInsetAdjustmentBehavior="automatic" />` instead of `<SafeAreaView>`"; also on FlatList and SectionList.
- The ScrollView must be the first component inside the route.
- Use `contentContainerStyle` padding and gap, not padding on the ScrollView.
- `useWindowDimensions`, never `Dimensions.get()`.
- Prefer flex `gap`.

**Styling**
- `{ borderCurve: 'continuous' }` on rounded corners (not capsules).
- CSS `boxShadow`; "NEVER use legacy React Native shadow or elevation styles".
- `fontVariant: 'tabular-nums'` on counters.
- `selectable` on data text.
- Semantic colours via `Color` from expo-router, with a web hex fallback.
- One icon family per platform: SF Symbols on iOS (`expo-symbols`), Material on Android. No emoji icons.
- `process.env.EXPO_OS` instead of `Platform.OS`; `React.use` instead of `useContext`.
- Kebab-case file names. The project currently uses PascalCase; do not rename just for this.

**Components (expo-ui)**
- Check `@expo/ui` first for sheet, picker, slider, toggle, menu and form section. The skill says "do NOT reach for … @gorhom/bottom-sheet". Every tree goes inside `Host`.
- `@expo/ui/swift-ui` is iOS-only: isolate it in `.ios.tsx`.

**Motion (expo-animation)**
- Gate by frequency: 100+/day (tab switch, keyboard, toggles) gets **no animation**. "Tab switches never slide."
- Pick the cheapest tool:
  - CSS transition for state changes.
  - Layout animations for mount/unmount.
  - Shared value + gesture for finger-driven motion.
  - The native stack for screen transitions.
  - Keyboard-controller for keyboard-following UI.
- Springs for finger-driven motion, in `{duration, dampingRatio}` form. Easing: `cubicBezier(0.23,1,0.32,1)`; never ease-in. Press feedback `scale 0.97`, 100–150 ms. Rows highlight instead of scaling.
- Never `setState` per frame. Never `scheduleOnRN` in `onUpdate`. Use `.get()/.set()`, not `.value`. `scheduleOnRN` replaces `runOnJS`.
- Never animate width/height/top, `BlurView` intensity or `elevation`. Never `scale(0)`.
- Reduced motion ships with the animation ("fewer and gentler").
- Haptics: selection on detents, Light impact on snap. One per action, same frame as the visual, never the only feedback.
- `GestureHandlerRootView` must wrap the app. No `babel.config.js` is needed in Expo.
- Judge feel on a release build, not in Expo Go.

**Design system (expo-design-system)**
- Extend the existing `src/theme/tokens.ts`; never add a second system. Every repeated value is a token.
- Avoid the "native slop" tells:
  - floating pill tab bar
  - everything-is-a-card
  - shadowboxing (shadow opacity ≥ 0.15)
  - 1 px borders everywhere
  - hand-rolled header
  - `TouchableOpacity`
  - staggered entrances on every visit
  - spinner blink
  - keyboard blindness
  - dark-mode amnesia
  - X-button-only sheets
  - safe-area collisions

---

## 15. Dependency plan (versions from `NM/expo/bundledNativeModules.json`)

Already in `package.json`: `@expo/ui`, `expo-glass-effect`, `expo-symbols`, `react-native-reanimated`, `react-native-worklets`, `react-native-gesture-handler`, `react-native-screens`, `react-native-safe-area-context`.

```bash
# Preferred (needs network to Expo's API):
npx expo install expo-haptics expo-blur react-native-maps react-native-keyboard-controller @react-native-segmented-control/segmented-control
# Fallback with pinned versions:
npm install expo-haptics@~58.0.7 expo-blur@~58.0.5 react-native-maps@1.29.11 react-native-keyboard-controller@1.22.7 @react-native-segmented-control/segmented-control@2.5.7
```
- Optional, not recommended now: `expo-image@~58.0.18` (only for `sf:` sources), `expo-maps@~58.0.11` (react-native-maps is better here).
- `@react-native-segmented-control/segmented-control` is optional: `@expo/ui/community/segmented-control` covers it with no new dependency.

**Avoid (not in Expo Go, or not worth it):**
- `@gorhom/bottom-sheet`: JavaScript only, but unmaintained and noisy on this stack (§8).
- `react-native-maps` with `PROVIDER_GOOGLE` on iOS: the Google subspec is not in Expo Go.
- `@react-native-vector-icons/get-image` and `@react-native-vector-icons/*`: needs a development build.
- `@shopify/flash-list`: not in the Expo Go list checked.
- `react-native-mmkv` and any other native module not in the Expo Go `package.json`.
- Changing Reanimated static feature flags or Info.plist keys: they need a native build.
- `useAnimatedKeyboard`: deprecated.

**Root wiring needed once** (in `src/app/_layout.tsx`, outermost):
```tsx
<GestureHandlerRootView style={{ flex: 1 }}>
  <KeyboardProvider>
    {/* existing SettingsProvider tree */}
  </KeyboardProvider>
</GestureHandlerRootView>
```

---

## Not verified (needs the iPhone or a later check)
1. Whether `useSafeAreaInsets().bottom` inside a native tab includes the tab bar height on iOS (inferred yes).
2. Custom sheet feel: tap versus pan on the handle, velocity projection constant, and `aria-valuenow` on web.
3. react-native-maps 1.29.11 behaviour on device under the new architecture (no 1.29-specific bug reports found either way); performance of 300 `pinColor` markers; pick-mode centre with `mapPadding`; the zoom⇄delta approximation versus MapKit.
4. `formSheet` + `sheetLargestUndimmedDetentIndex` over native tabs (covers the tab bar?).
5. Reanimated CSS pseudo selectors (`:active`) on device.
6. Keyboard-controller components on web (expected no-op).
7. `CADisableMinimumFrameDurationOnPhone` in Expo Go (120 fps).
8. Jest with react-native-maps / keyboard-controller (not installed, not run).
9. Expo docs, docs.swmansion.com and gorhom.dev were blocked. GitHub docs on `main` may describe newer releases than the installed versions; the installed typings were treated as authoritative.
