import { describe, expect, it } from 'vitest';
import {
  extractUrlsFromCell,
  isMultiUrlString,
  parseBrokerSeedCsv,
  serializeCsv,
} from '../src/shared/csv';

describe('CSV import and export', () => {
  it('parses flexible broker CSV headers and optional seed URLs', () => {
    const csv = [
      'Company Name,Website,Privacy Policy URL,Opt-Out URL',
      '"Acme Data, Inc.",acmedata.com,https://acmedata.com/privacy,https://acmedata.com/opt-out',
      'Beta Broker,https://www.betabroker.io,,',
      'Duplicate Acme,https://www.acmedata.com,,',
    ].join('\n');

    const result = parseBrokerSeedCsv(csv);
    expect(result.items).toHaveLength(2);
    expect(result.skippedRows).toBe(1);
    expect(result.items[0].brokerName).toBe('Acme Data, Inc.');
    expect(result.items[0].primaryDomain).toBe('acmedata.com');
    expect(result.items[0].privacyUrl).toBe('https://acmedata.com/privacy');
    expect(result.items[0].dsarUrl).toBe('https://acmedata.com/opt-out');
    expect(result.items[1].primaryDomain).toBe('betabroker.io');
  });

  it('expands multi-URL cells separated by semicolons and fixes missing-colon scheme typos', () => {
    const urls = extractUrlsFromCell(
      'https://www.healthcare.com;%20https//www.pivothealth.com; www.geotax.com',
    );
    expect(urls).toEqual([
      'https://www.healthcare.com/',
      'https://www.pivothealth.com/',
      'https://www.geotax.com/',
    ]);
    expect(isMultiUrlString('https://enformion.com;%20tracers.com/')).toBe(true);
    expect(isMultiUrlString('https://enformion.com/')).toBe(false);

    const csv = [
      'broker_name,url,privacy_url',
      'Precisely,"www.precisely.com; www.cloud.precisely.com; www.geotax.com","preferences.inmarket.com; inmarket.com/privacy"',
    ].join('\n');
    const parsed = parseBrokerSeedCsv(csv);
    expect(parsed.items.map((i) => i.primaryDomain)).toEqual([
      'precisely.com',
      'cloud.precisely.com',
      'geotax.com',
    ]);
    expect(parsed.items[0].privacyUrls).toEqual([
      'https://preferences.inmarket.com/',
      'https://inmarket.com/privacy',
    ]);
  });

  it('parses California 2026 CPPA registry headers and filters by precise geolocation', () => {
    const csv = [
      'Broker ID,Data broker name:,Doing Business As (DBA),Data broker primary website:,Data broker\'s primary website that contains details on how consumers can exercise their CA Consumer Privacy rights:,Data broker collects consumers\' precise geolocation',
      '1000,01Advertising Inc.,,https://www.01advertising.com,https://www.01advertising.com/legal/dsar/,Yes',
      '1001,"Swarm Holdings, Inc.",,www.theswarm.com,https://www.theswarm.com/privacy,No',
      '1002,Acronymix LLC,Acro,acronymix.com,https://acronymix.com/privacy,Yes',
    ].join('\n');

    const allResult = parseBrokerSeedCsv(csv);
    expect(allResult.hasPreciseLocationColumn).toBe(true);
    expect(allResult.totalBrokersBeforeFilter).toBe(3);
    expect(allResult.preciseLocationCount).toBe(2);
    expect(allResult.items).toHaveLength(3);

    const geoOnly = parseBrokerSeedCsv(csv, { onlyPreciseLocation: true });
    expect(geoOnly.items).toHaveLength(2);
    expect(geoOnly.items.map((i) => i.primaryDomain)).toEqual([
      '01advertising.com',
      'acronymix.com',
    ]);
    expect(geoOnly.items[1].dba).toBe('Acro');
    expect(geoOnly.items[0].collectsPreciseLocation).toBe(true);
  });

  it('escapes commas, quotes, and newlines properly when serializing CSV', () => {
    const out = serializeCsv(
      ['name', 'quote'],
      [['Acme, LLC', 'He said "no bots"\non line 2']],
    );
    expect(out).toBe('name,quote\r\n"Acme, LLC","He said ""no bots""\non line 2"\r\n');
  });
});
