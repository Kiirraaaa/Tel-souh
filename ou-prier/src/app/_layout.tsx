import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';

import { LocationProvider } from '@/features/location/LocationProvider';
import { PlacesProvider } from '@/features/places/PlacesProvider';
import { SettingsProvider, useSettings } from '@/features/settings/SettingsProvider';
import { useI18n } from '@/i18n';
import { AppThemeProvider, useTheme } from '@/theme';

// Keep the splash screen up until the saved settings are read (see ThemedApp).
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

export default function RootLayout() {
  // Gestures (sheets, drags) need GestureHandlerRootView at the very top; KeyboardProvider
  // lets screens follow the keyboard frame by frame. Neither draws anything, so the rule
  // below — nothing on screen before the saved settings are read — still holds.
  return (
    <GestureHandlerRootView style={styles.root}>
      <KeyboardProvider>
        <SettingsProvider>
          <ThemedApp />
        </SettingsProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

function ThemedApp() {
  const { settings, ready } = useSettings();

  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  // Nothing is drawn until the saved settings are known. Screens read them once, when they
  // open (rules already accepted, last map view, chosen city…): a screen opened first — a
  // reloaded web page, a link — would otherwise start from the defaults and stay there.
  if (!ready) return null;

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
        border: colors.separator,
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

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
