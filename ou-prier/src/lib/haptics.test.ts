import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

import { haptics, setHapticsEnabled } from './haptics';

describe('haptics', () => {
  const originalOS = Platform.OS;
  afterEach(() => {
    Platform.OS = originalOS;
    setHapticsEnabled(true);
    jest.clearAllMocks();
  });

  it('plays the meaning asked for on a phone', () => {
    Platform.OS = 'ios';
    haptics.selection();
    haptics.tap();
    haptics.success();
    expect(Haptics.selectionAsync).toHaveBeenCalledTimes(1);
    expect(Haptics.impactAsync).toHaveBeenCalledWith(Haptics.ImpactFeedbackStyle.Light);
    expect(Haptics.notificationAsync).toHaveBeenCalledWith(
      Haptics.NotificationFeedbackType.Success,
    );
  });

  it('stays silent when the setting is off', () => {
    Platform.OS = 'ios';
    setHapticsEnabled(false);
    haptics.selection();
    haptics.error();
    expect(Haptics.selectionAsync).not.toHaveBeenCalled();
    expect(Haptics.notificationAsync).not.toHaveBeenCalled();
  });

  it('stays silent on the web', () => {
    Platform.OS = 'web';
    haptics.tap();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  });

  it('never lets a failure escape', async () => {
    Platform.OS = 'ios';
    (Haptics.selectionAsync as jest.Mock).mockReturnValueOnce(Promise.reject(new Error('no')));
    expect(() => haptics.selection()).not.toThrow();
    await Promise.resolve();
  });
});
