import { AppTabs } from '@/components/navigation/AppTabs';

/**
 * Three tabs: Carte (`index`, no header), Prières and Réglages (each with its own stack, for
 * the large title). Native tab bar on phones, JavaScript tabs on the web: see `AppTabs`.
 */
export default function TabsLayout() {
  return <AppTabs />;
}
