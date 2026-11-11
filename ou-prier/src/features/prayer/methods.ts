import { CalculationMethod, CalculationParameters } from 'adhan';

/**
 * Calculation methods offered in the settings.
 *
 * Prayer times depend on conventions (the sun's angle below the horizon for Fajr and Isha) that
 * differ between countries and mosques. There is no single "right" answer, so the app picks a
 * sensible default for the user's region and lets them change it to match their local mosque.
 */
export const CALC_METHODS = [
  'mwl',
  'isna',
  'moonsighting',
  'france_12',
  'france_15',
  'france_18',
  'egypt',
  'karachi',
  'umm_al_qura',
  'dubai',
  'kuwait',
  'qatar',
  'singapore',
  'turkey',
  'tehran',
] as const;
export type CalcMethodId = (typeof CALC_METHODS)[number];

export function isCalcMethodId(value: unknown): value is CalcMethodId {
  return typeof value === 'string' && (CALC_METHODS as readonly string[]).includes(value);
}

/** Fajr / Isha angles shown next to each method in the settings, for transparency. */
export const METHOD_ANGLES: Record<CalcMethodId, { fajr: number; isha: number | null }> = {
  mwl: { fajr: 18, isha: 17 },
  isna: { fajr: 15, isha: 15 },
  moonsighting: { fajr: 18, isha: 18 },
  france_12: { fajr: 12, isha: 12 },
  france_15: { fajr: 15, isha: 15 },
  france_18: { fajr: 18, isha: 18 },
  egypt: { fajr: 19.5, isha: 17.5 },
  karachi: { fajr: 18, isha: 18 },
  // Umm al-Qura and Qatar set Isha a fixed 90 minutes after Maghrib instead of using an angle.
  umm_al_qura: { fajr: 18.5, isha: null },
  dubai: { fajr: 18.2, isha: 18.2 },
  kuwait: { fajr: 18, isha: 17.5 },
  qatar: { fajr: 18, isha: null },
  singapore: { fajr: 20, isha: 18 },
  turkey: { fajr: 18, isha: 17 },
  tehran: { fajr: 17.7, isha: 14 },
};

/** A fresh, mutable parameter object for the method (adhan mutates it when we set the madhab). */
export function parametersFor(method: CalcMethodId): CalculationParameters {
  switch (method) {
    case 'mwl':
      return CalculationMethod.MuslimWorldLeague();
    case 'isna':
      return CalculationMethod.NorthAmerica();
    case 'moonsighting':
      return CalculationMethod.MoonsightingCommittee();
    case 'egypt':
      return CalculationMethod.Egyptian();
    case 'karachi':
      return CalculationMethod.Karachi();
    case 'umm_al_qura':
      return CalculationMethod.UmmAlQura();
    case 'dubai':
      return CalculationMethod.Dubai();
    case 'kuwait':
      return CalculationMethod.Kuwait();
    case 'qatar':
      return CalculationMethod.Qatar();
    case 'singapore':
      return CalculationMethod.Singapore();
    case 'turkey':
      return CalculationMethod.Turkey();
    case 'tehran':
      return CalculationMethod.Tehran();
    // The three conventions in use in France are not built into adhan: plain angles.
    case 'france_12':
      return new CalculationParameters('Other', 12, 12);
    case 'france_15':
      return new CalculationParameters('Other', 15, 15);
    case 'france_18':
      return new CalculationParameters('Other', 18, 18);
  }
}

const REGION_DEFAULTS: Record<string, CalcMethodId> = {
  CA: 'isna',
  US: 'isna',
  MX: 'isna',
  FR: 'france_12',
  MC: 'france_12',
  GB: 'moonsighting',
  IE: 'moonsighting',
  TR: 'turkey',
  SA: 'umm_al_qura',
  AE: 'dubai',
  KW: 'kuwait',
  QA: 'qatar',
  EG: 'egypt',
  SD: 'egypt',
  LY: 'egypt',
  SY: 'egypt',
  LB: 'egypt',
  IQ: 'egypt',
  PK: 'karachi',
  IN: 'karachi',
  BD: 'karachi',
  AF: 'karachi',
  SG: 'singapore',
  MY: 'singapore',
  ID: 'singapore',
  BN: 'singapore',
  IR: 'tehran',
};

/**
 * Default method for a region (ISO 3166-1 alpha-2, e.g. "CA"). The Muslim World League
 * convention is the fallback because it is the most widely used reference worldwide.
 */
export function defaultMethodForRegion(regionCode: string | null | undefined): CalcMethodId {
  return (regionCode && REGION_DEFAULTS[regionCode.toUpperCase()]) || 'mwl';
}
