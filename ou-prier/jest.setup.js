/* eslint-env jest */
// AsyncStorage is a native module: under Jest it is replaced by the in-memory mock shipped with the library.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
