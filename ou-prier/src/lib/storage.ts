import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * JSON helpers over AsyncStorage. Every call is defensive: storage can be unavailable
 * (private browsing on web, full disk) and the app must keep working without it.
 */

const PREFIX = 'ouprier:';

export function storageKey(name: string): string {
  return PREFIX + name;
}

export async function readJson<T>(name: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(storageKey(name));
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Returns false when the value could not be saved. */
export async function writeJson(name: string, value: unknown): Promise<boolean> {
  try {
    await AsyncStorage.setItem(storageKey(name), JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export async function removeKey(name: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(storageKey(name));
  } catch {
    // Nothing to do: the value is simply left in place.
  }
}

/** Removes everything this app stored on the device (used by "erase my data"). */
export async function clearAppStorage(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const mine = keys.filter((key) => key.startsWith(PREFIX));
    if (mine.length > 0) await AsyncStorage.multiRemove(mine);
  } catch {
    // Ignore: nothing else can be done from here.
  }
}
