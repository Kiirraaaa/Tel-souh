import type { Messages } from '../../translate';

export const guidelines: Messages['guidelines'] = {
  title: 'Contribution rules',
  intro:
    'This map runs on trust: from people looking for a place, and from the hosts who open their door. By contributing, you agree to the following.',
  rule1:
    'Only add places where praying is really possible, ideally after talking to the person in charge.',
  rule2:
    'Follow local law. In some countries or provinces (Québec among them), prayer in public institutions and public spaces is regulated: do not add a place where it is forbidden.',
  rule3: 'No personal data: no names of people, no private phone numbers, no home addresses.',
  rule4:
    'Describe the place in your own words. Do not copy information from Google Maps or other services.',
  rule5: 'Stay respectful: no insults, no advertising, nothing unrelated to prayer.',
  rule6:
    'The person in charge of a place can ask for its removal at any time; it is then taken off the map.',
  rule7:
    'Places you add are published under the open ODbL licence, like OpenStreetMap, so that the community can reuse them.',
  rule8:
    'Content reported several times is hidden automatically. Repeated abuse leads to contributions being blocked.',
  accept: 'I accept the rules',
  accepted: 'Rules accepted',
};

export const privacy: Messages['privacy'] = {
  title: 'Privacy and sources',
  notTitle: 'What the app does not do',
  notBody: 'No mandatory account, no advertising, no analytics, no data resale.',
  locationTitle: 'Your position',
  locationBody:
    'It is used to centre the map, sort places by distance and calculate prayer times. It is processed on your phone and is not sent to any server.',
  networkTitle: 'What is transmitted',
  networkBody:
    "To display itself, the map requests images and the list of places for the visible area: a rectangle, never your exact position. As with any website, the services contacted see your IP address: the base map provider, the OpenStreetMap servers (Overpass) for mosques, Photon (komoot) when you search for a city, and the app's shared database when it is enabled.",
  contributionsTitle: 'Your contributions',
  contributionsBody:
    'When you add, confirm or report a place, an anonymous identifier is created — no email, no phone number — to limit abuse. It is never shown to other users. You can erase your data in Settings › My data.',
  sourcesTitle: 'Sources and licences',
  sourcesBody:
    'Base map and places marked "OpenStreetMap": © OpenStreetMap contributors, data under the ODbL licence. Places added by the community are published under the same licence. Prayer times are calculated with the Adhan library. City search: Photon, by komoot.',
  osmCopyright: 'OpenStreetMap licence',
  contactTitle: 'Contact',
  contactBody: 'A question, a removal request or a data deletion request: {email}',
};
