import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

/**
 * Haptic feedback with Apple's meanings (apple-reference §7). Call the function that says what
 * happened, once per action, in the same frame as the visual change — never as the only
 * feedback. Native controls that already vibrate (switches, native pickers) get nothing extra.
 *
 * Silent on the web (deterministic for the browser tests) and when the user turned the
 * "Retours haptiques" setting off. The setting is mirrored here by `SettingsProvider`, so any
 * code can call these without React.
 */

let enabled = true;

/** Kept up to date by `SettingsProvider` from the saved `haptics` setting. */
export function setHapticsEnabled(value: boolean) {
  enabled = value;
}

export function hapticsEnabled(): boolean {
  return enabled && Platform.OS !== 'web';
}

function fire(play: () => Promise<void>) {
  if (!hapticsEnabled()) return;
  try {
    // Feedback must never break a flow: a missing module or a refusal is ignored.
    play().catch(() => undefined);
  } catch {
    // ignore
  }
}

export const haptics = {
  /** A value changed among discrete choices: filter chip, segment, picker, marker. */
  selection: () => fire(() => Haptics.selectionAsync()),
  /** A light tap: a prominent button pressed, a small element popping. */
  tap: () => fire(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)),
  /** Something soft settling into place: a sheet reaching a detent after a drag. */
  snap: () => fire(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft)),
  /** A task completed: place saved, "I prayed here", aligned with the qibla. */
  success: () => fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)),
  /** Something needs attention: the place may already exist. */
  warning: () => fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning)),
  /** It failed: validation refused, network error on save. */
  error: () => fire(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error)),
};
