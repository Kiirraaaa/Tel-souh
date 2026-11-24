/* eslint-env jest */
// AsyncStorage is a native module: under Jest it is replaced by the in-memory mock shipped with the library.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// Gesture Handler 3 calls Worklets.getUIRuntimeHolder() when it starts. The Reanimated Jest
// resolver serves the web build of react-native-worklets, where that call throws
// asynchronously and kills the run: give it an empty holder instead.
jest.mock('react-native-worklets', () => ({
  ...jest.requireActual('react-native-worklets'),
  getUIRuntimeHolder: () => ({}),
}));

// The keyboard library is native code; its package ships a Jest replacement.
jest.mock('react-native-keyboard-controller', () =>
  require('react-native-keyboard-controller/jest'),
);

// Haptics are native too: under Jest every call resolves and does nothing.
jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn(() => Promise.resolve()),
  impactAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: {
    Light: 'light',
    Medium: 'medium',
    Heavy: 'heavy',
    Soft: 'soft',
    Rigid: 'rigid',
  },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
