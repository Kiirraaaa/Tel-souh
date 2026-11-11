This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## This project (Où Prier)

Read `README.md` first (French): what the app does, what was verified, what was not.

- Screens are in `src/app/`; everything else is under `src/features/<domain>/`, `src/components/`, `src/lib/`, `src/i18n/`.
- Every user-facing string goes through `useI18n()`; French (`src/i18n/locales/fr`) defines the keys, English must match (type-checked and tested).
- Colours and spacing come from `useTheme()` (`src/theme/tokens.ts`); icons from `@/components/ui` `Icon` (MaterialCommunityIcons names).
- Places come from three sources behind `usePlaces()`: OpenStreetMap (read-only), the shared Supabase database, or device storage. Data sources throw only `PlaceError`.
- The map is one HTML page (`src/features/map/page-script.ts`, plain ES5 in a string) shown in a WebView on native and an iframe on web. Place names are untrusted: never put them in the page as HTML.
- `npx expo install` needs network access to Expo's servers; when it is blocked, take versions from `node_modules/expo/bundledNativeModules.json`.
- Screens read the saved settings once, when they open: `src/app/_layout.tsx` renders nothing until they are loaded. A screen can be the first one (a link, a reloaded web page): leave it with `leaveScreen()` from `@/lib/navigation`, never a bare `router.back()`.
- What cannot be tried without a phone is written as pure functions with unit tests (`src/features/map/bridge-core.ts`, `navigation-policy.ts`, `src/features/location/compass-access.ts`). Keep it that way.
- When to fetch the places of a map view, from which box, and which late answers to ignore: `src/features/places/region-loader.ts` (plain class, tested). `PlacesProvider` only passes its results on.
- Someone else's contribution must never be able to hide an OpenStreetMap place (`mergePlaces` in `src/features/places/logic.ts`), and nothing that says where the user is may be sent anywhere: areas asked of servers are snapped to a coarse grid (`requestBoundsFor`). The privacy texts (`src/i18n/locales/*/legal.ts`, the welcome screen, `app.json`) must stay true to what the code does.
- Before finishing: `npm run check` (types, lint, unit tests). After touching the map page: `npm run e2e:map`. After touching screens: `npm run build:web && npm run e2e`. After touching `supabase/`, `src/lib/supabase.ts` or `src/features/places/supabase-repository.ts`: `npm run test:db` (needs PostgreSQL with `pgbench`; includes bursts of simultaneous requests) and `npm run e2e:community` (several browser users against the real SQL functions; `e2e/supabase-emulator.mjs` imitates Supabase's HTTP layer and must follow any change to how the app calls it).
