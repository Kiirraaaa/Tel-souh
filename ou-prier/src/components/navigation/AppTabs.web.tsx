import { JsTabs } from './JsTabs';

/**
 * Web: always the JavaScript tabs. `expo-router/native-tabs` renders a floating dark pill at
 * the top of the page, without icons, on the web: it must never be used here.
 */
export function AppTabs() {
  return <JsTabs />;
}
