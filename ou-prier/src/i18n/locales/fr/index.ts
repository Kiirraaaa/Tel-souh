import { amenity, category, common, compass, errors, tabs, time, trust } from './common';
import { guidelines, privacy } from './legal';
import { method, prayer, settings } from './prayer';
import { add, map, myPlaces, onboarding, place, reading, report, search } from './screens';

/** French is the reference language: this object defines the shape of every dictionary. */
export const fr = {
  common,
  tabs,
  time,
  compass,
  errors,
  category,
  amenity,
  trust,
  prayer,
  method,
  settings,
  map,
  place,
  add,
  report,
  search,
  myPlaces,
  onboarding,
  reading,
  guidelines,
  privacy,
};
