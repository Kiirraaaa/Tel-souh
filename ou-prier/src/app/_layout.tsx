import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';

import { LocationProvider } from '@/features/location/LocationProvider';
import { PlacesProvider } from '@/features/places/PlacesProvider';
import { SettingsProvider, useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { AppThemeProvider, useTheme } from '@/theme';

// Keep the splash screen up until the saved settings are read, to avoid a flash of defaults.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  return (
    <SettingsProvider>
      <ThemedApp />
    </SettingsProvider>
  );
}

function ThemedApp() {
  const { settings, ready } = useSettings();

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  return (
    <AppThemeProvider preference={settings.theme}>
      <LocationProvider>
        <PlacesProvider>
          <Navigation />
        </PlacesProvider>
      </LocationProvider>
    </AppThemeProvider>
  );
}

function Navigation() {
  const { colors, scheme } = useTheme();
  const { t } = useI18n();

  const navigationTheme = useMemo(() => {
    const base = scheme === 'dark' ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.background,
        text: colors.text,
        border: colors.border,
        notification: colors.danger,
      },
    };
  }, [scheme, colors]);

  return (
    <ThemeProvider value={navigationTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.background },
          headerTintColor: colors.text,
          headerShadowVisible: false,
          headerBackTitle: t('common.back'),
          contentStyle: { backgroundColor: colors.background },
        }}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false, title: t('common.appName') }} />
        <Stack.Screen name="welcome" options={{ headerShown: false, title: t('common.appName') }} />
        <Stack.Screen name="place/[id]" options={{ title: '' }} />
        {/*
          Plain pushed screens, not modal sheets: on iPhone a sheet is dismissed by dragging
          down — the very gesture used to move a map — and it has no back button.
        */}
        <Stack.Screen name="add" options={{ title: t('add.titleNew') }} />
        <Stack.Screen name="report/[id]" options={{ title: t('report.title') }} />
        <Stack.Screen name="search" options={{ title: t('search.title') }} />
        <Stack.Screen name="my-places" options={{ title: t('myPlaces.title') }} />
        <Stack.Screen name="guidelines" options={{ title: t('guidelines.title') }} />
        <Stack.Screen name="privacy" options={{ title: t('privacy.title') }} />
      </Stack>
    </ThemeProvider>
  );
}
