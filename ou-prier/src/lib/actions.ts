import { Alert, Linking, Platform, Share } from 'react-native';

import type { LatLng } from '@/lib/geo';

/**
 * Small platform differences hidden behind one call each: confirmation dialogs (there is no
 * `Alert` in browsers), sharing, and handing a destination to the phone's own maps app.
 */

export type ConfirmOptions = {
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
};

/** Resolves true when the user confirmed. */
export function confirmAsync(options: ConfirmOptions): Promise<boolean> {
  if (Platform.OS === 'web') {
    const text = options.message ? `${options.title}\n\n${options.message}` : options.title;
    return Promise.resolve(typeof window !== 'undefined' && window.confirm(text));
  }
  return new Promise((resolve) => {
    Alert.alert(
      options.title,
      options.message,
      [
        { text: options.cancelLabel, style: 'cancel', onPress: () => resolve(false) },
        {
          text: options.confirmLabel,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

/** Opens a web address in the browser. Only http(s) links are ever opened. */
export async function openLink(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    await Linking.openURL(url);
  } catch {
    // No browser available: nothing useful to do.
  }
}

/** Walking directions to a point, in Apple Maps on iOS and Google Maps elsewhere. */
export function directionsUrl(destination: LatLng): string {
  const target = `${destination.lat.toFixed(6)},${destination.lng.toFixed(6)}`;
  return Platform.OS === 'ios'
    ? `https://maps.apple.com/?daddr=${target}&dirflg=w`
    : `https://www.google.com/maps/dir/?api=1&destination=${target}&travelmode=walking`;
}

/** A link that shows a point on a public map, for sharing with someone who lacks the app. */
export function publicMapUrl(point: LatLng): string {
  const lat = point.lat.toFixed(5);
  const lng = point.lng.toFixed(5);
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=18/${lat}/${lng}`;
}

export type ShareOutcome = 'shared' | 'copied' | 'unavailable';

/** Opens the system share sheet; in browsers without one, copies the text instead. */
export async function shareText(message: string): Promise<ShareOutcome> {
  if (Platform.OS !== 'web') {
    try {
      await Share.share({ message });
      return 'shared';
    } catch {
      return 'unavailable';
    }
  }
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ text: message });
      return 'shared';
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(message);
      return 'copied';
    }
  } catch {
    // The user closed the share sheet, or the browser refused: not an error worth showing.
  }
  return 'unavailable';
}
