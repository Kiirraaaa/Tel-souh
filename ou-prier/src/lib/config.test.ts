import { parseSiteAddress } from './config';

describe('parseSiteAddress', () => {
  it('gives the origin and the full address of a plain site', () => {
    expect(parseSiteAddress('https://ouprier.example')).toEqual({
      origin: 'https://ouprier.example',
      url: 'https://ouprier.example',
    });
  });

  it('spells the address the way browsers do', () => {
    expect(parseSiteAddress('  HTTPS://OuPrier.Example:443/  ')).toEqual({
      origin: 'https://ouprier.example',
      url: 'https://ouprier.example',
    });
  });

  it('keeps a sub-path for shared links but not for the origin', () => {
    expect(parseSiteAddress('https://example.org/OuPrier/')).toEqual({
      origin: 'https://example.org',
      url: 'https://example.org/OuPrier',
    });
    expect(parseSiteAddress('https://example.org/app?utm=1#top')).toEqual({
      origin: 'https://example.org',
      url: 'https://example.org/app',
    });
  });

  it('keeps an unusual port', () => {
    expect(parseSiteAddress('https://example.org:8443/app')).toEqual({
      origin: 'https://example.org:8443',
      url: 'https://example.org:8443/app',
    });
  });

  it('accepts a domain name in its ASCII form', () => {
    expect(parseSiteAddress('https://xn--oprier-3ya.example').origin).toBe(
      'https://xn--oprier-3ya.example',
    );
  });

  it('refuses anything that is not a plain https address', () => {
    for (const value of [
      undefined,
      '',
      '   ',
      'ouprier.example',
      'http://ouprier.example',
      'ftp://ouprier.example',
      'https://',
      'https:///path',
      'https://user:secret@ouprier.example',
      'https://oùprier.example',
      'https://ouprier .example',
      'https://ouprier.example:port',
      'javascript:alert(1)',
    ]) {
      expect(parseSiteAddress(value)).toEqual({ origin: '', url: '' });
    }
  });
});
