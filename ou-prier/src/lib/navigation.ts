import { router } from 'expo-router';

/**
 * Leaves the current screen: back when there is a screen to go back to, otherwise to the map.
 *
 * A screen can be the first one — opened from a link, or a web page that was reloaded — and
 * then "back" alone would do nothing and leave the person stranded on it.
 */
export function leaveScreen(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}
