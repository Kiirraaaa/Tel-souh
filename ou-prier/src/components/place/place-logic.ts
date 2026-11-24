/**
 * Small decisions of the place page that do not need a phone to be checked (unit-tested in
 * `place-logic.test.ts`).
 */

export type Reach = 'comfortable' | 'tight' | 'too_far';
export type InlineTone = 'neutral' | 'info' | 'accent' | 'success' | 'warning' | 'danger';

/**
 * "Kind · distance · walking time" under the place's name. The kind is left out when the
 * place has no name: its title already is the kind.
 */
export function placeMetaLine(parts: {
  named: boolean;
  kind: string;
  distance: string | null;
  walk: string | null;
}): string {
  return [parts.named ? parts.kind : null, parts.distance, parts.walk].filter(Boolean).join(' · ');
}

/**
 * Tint of the "reachable in time" line: green while there is time to get there (comfortable
 * or just in time), the warning colour when it is too far.
 */
export function reachTone(reach: Reach): InlineTone {
  return reach === 'too_far' ? 'warning' : 'success';
}

/**
 * Whether confirming "I prayed here" deserves the celebration (bouncy check mark, success
 * haptic): only when it goes from not confirmed to confirmed — never when the page opens on a
 * place already confirmed, nor when the confirmation is taken back.
 */
export function celebratesConfirmation(before: boolean, after: boolean): boolean {
  return !before && after;
}
