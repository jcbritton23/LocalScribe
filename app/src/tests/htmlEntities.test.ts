import { decodeHtmlEntities, repairMalformedEntityFragments } from '../lib/text/htmlEntities';

describe('htmlEntities helpers', () => {
  it('decodes repeated named and numeric entities', () => {
    expect(decodeHtmlEntities('Patient&amp;#x2019;s &amp;nbsp;note')).toBe('Patient’s  note');
  });

  it('repairs malformed entity fragments before decode', () => {
    const repaired = repairMalformedEntityFragments('Patient & #x2019 mood &nbsp stable');
    expect(repaired).toBe('Patient &#x2019; mood &nbsp; stable');
    expect(decodeHtmlEntities(repaired)).toBe('Patient ’ mood   stable');
  });
});
