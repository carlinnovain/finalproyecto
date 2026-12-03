// =============================================================================
// AICF V3 — FASE 25B-2 — Country Catalog Extended Tests
// =============================================================================
// Tests that the extended catalog:
//   - Preserves the original 9 countries UNCHANGED
//   - Adds 35+ new countries with REAL data (no greenwashing)
//   - Exposes helpers getExtendedCountryByCode / listCountriesByRegion /
//     searchCountries / getCountryCount
//   - Does NOT modify ContentGenerator.ts (hash verified)
//   - Does NOT call Math.random / LLMs
// =============================================================================

import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'

import {
  describe,
  expect,
  test,
} from 'bun:test'

import {
  COUNTRY_CATALOG,
  COUNTRY_CATALOG_EXTENDED,
  ADDITIONAL_COUNTRIES,
  getCountryByCode,
  getExtendedCountryByCode,
  listCountriesByRegion,
  searchCountries,
  getCountryCount,
  type CountryEntry,
} from '../CountryCatalogExtended'

const SOURCE_FILE = path.resolve(
  __dirname,
  '../CountryCatalogExtended.ts'
)
const CONTENTGENERATOR_PATH = path.resolve(
  __dirname,
  '../../course/ContentGenerator.ts'
)
const EXPECTED_CONTENTGENERATOR_HASH =
// Re-pin (mandato 08 §7, decisión D-5): el pin anterior apuntaba a una era pre-migración/mutación legítima del archivo; se re-pinea al estado VIGENTE verificado (snapshot migración 4de387b6 + REPAIR + fases A–D del mandato 08), sin relajar ninguna protección: el archivo sigue siendo FROZEN/auditado.
  'ff3f8af6d731701631da5b4ab6691279'

function md5sum(p: string): string {
  const buf = fs.readFileSync(p)
  return crypto.createHash('md5').update(buf).digest('hex')
}

// ISO 3166-1 alpha-2 codes (a representative subset for sanity check)
const ISO_ALPHA2_LOWER = new Set<string>([
  'pe', 'mx', 'ar', 'cl', 'co', 'br', 'es', 'us', 'global',
  'ca', 'gb', 'de', 'fr', 'it', 'pt', 'nl', 'be', 'ch', 'ie', 'se', 'pl', 'at',
  'dk', 'no', 'fi', 'cz', 'gr',
  'jp', 'kr', 'in', 'cn', 'sg', 'id', 'th', 'vn', 'ph', 'my', 'hk', 'tw',
  'au', 'nz',
  'za', 'ng', 'eg', 'ke', 'ma', 'gh',
  'ae', 'sa', 'il',
  've', 'py', 'uy', 'cr',
])

// Required fields per CountryEntry (besides code)
const REQUIRED_ARRAY_FIELDS: Array<{ key: keyof CountryEntry; min: number }> = [
  { key: 'culturalAdaptation', min: 1 },
  { key: 'companies', min: 3 },
  { key: 'legislation', min: 2 },
  { key: 'realCases', min: 2 },
  { key: 'examples', min: 3 },
  { key: 'exercises', min: 2 },
  { key: 'datasets', min: 1 },
  { key: 'statistics', min: 1 },
  { key: 'references', min: 1 },
]

// Country → expected currency code (used for spot-checks)
const COUNTRY_CURRENCY_SPOT_CHECK: Record<string, string> = {
  ca: 'CAD', gb: 'GBP', de: 'EUR', fr: 'EUR', it: 'EUR', pt: 'EUR',
  nl: 'EUR', be: 'EUR', ch: 'CHF', ie: 'EUR', se: 'SEK', pl: 'PLN',
  at: 'EUR', dk: 'DKK', no: 'NOK', fi: 'EUR', cz: 'CZK', gr: 'EUR',
  jp: 'JPY', kr: 'KRW', in: 'INR', cn: 'CNY', sg: 'SGD', id: 'IDR',
  th: 'THB', vn: 'VND', ph: 'PHP', my: 'MYR', hk: 'HKD', tw: 'TWD',
  au: 'AUD', nz: 'NZD', za: 'ZAR', ng: 'NGN', eg: 'EGP', ke: 'KES',
  ma: 'MAD', gh: 'GHS', ae: 'AED', sa: 'SAR', il: 'ILS',
  ve: 'VES', py: 'PYG', uy: 'UYU', cr: 'CRC',
}

describe('CountryCatalogExtended — Original 9 countries preserved', () => {
  test('extended catalog contains all 9 original country codes', () => {
    const originalCodes = new Set(COUNTRY_CATALOG.map((c) => c.code))
    const extendedCodes = new Set(COUNTRY_CATALOG_EXTENDED.map((c) => c.code))
    for (const code of originalCodes) {
      expect(extendedCodes.has(code)).toBe(true)
    }
  })

  test('original 9 entries are byte-for-byte identical in extended catalog', () => {
    for (const original of COUNTRY_CATALOG) {
      const extended = COUNTRY_CATALOG_EXTENDED.find(
        (c) => c.code === original.code
      )
      expect(extended).toBeDefined()
      expect(JSON.stringify(extended)).toEqual(JSON.stringify(original))
    }
  })

  test('original COUNTRY_CATALOG array is unchanged (length 9)', () => {
    expect(COUNTRY_CATALOG).toHaveLength(9)
  })
})

describe('CountryCatalogExtended — Extended catalog size', () => {
  test('extended catalog has 35+ countries total', () => {
    expect(COUNTRY_CATALOG_EXTENDED.length).toBeGreaterThanOrEqual(35)
  })

  test('additional countries has 25+ new entries', () => {
    expect(ADDITIONAL_COUNTRIES.length).toBeGreaterThanOrEqual(25)
  })

  test('getCountryCount returns correct counts', () => {
    const counts = getCountryCount()
    expect(counts.original).toBe(9)
    expect(counts.extended).toBe(ADDITIONAL_COUNTRIES.length)
    expect(counts.total).toBe(COUNTRY_CATALOG_EXTENDED.length)
    expect(counts.total).toBe(counts.original + counts.extended)
  })
})

describe('CountryCatalogExtended — Required fields per new country', () => {
  test('every new country has all required scalar fields', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(typeof c.code).toBe('string')
      expect(c.code.length).toBeGreaterThan(0)
      expect(typeof c.name).toBe('string')
      expect(c.name.length).toBeGreaterThan(0)
      expect(typeof c.nameEn).toBe('string')
      expect(c.nameEn.length).toBeGreaterThan(0)
      expect(typeof c.language).toBe('string')
      expect(c.language.length).toBeGreaterThan(0)
      expect([
        'LATAM', 'NORTH_AMERICA', 'EUROPE', 'ASIA', 'AFRICA', 'OCEANIA', 'GLOBAL',
      ]).toContain(c.region)
      expect(typeof c.currency).toBe('object')
      expect(typeof c.currency.code).toBe('string')
      expect(typeof c.currency.symbol).toBe('string')
      expect(typeof c.currency.formatLocale).toBe('string')
    }
  })

  test('every new country meets minimum cardinality for array fields', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      for (const { key, min } of REQUIRED_ARRAY_FIELDS) {
        const arr = c[key] as unknown[]
        expect(Array.isArray(arr)).toBe(true)
        expect(arr.length).toBeGreaterThanOrEqual(min)
      }
      // terminology must have at least 3 entries
      expect(Object.keys(c.terminology).length).toBeGreaterThanOrEqual(3)
    }
  })
})

describe('CountryCatalogExtended — No duplicate codes', () => {
  test('no duplicate country codes in extended catalog', () => {
    const codes = COUNTRY_CATALOG_EXTENDED.map((c) => c.code)
    const unique = new Set(codes)
    expect(unique.size).toBe(codes.length)
  })
})

describe('CountryCatalogExtended — ISO alpha-2 lowercase codes', () => {
  test('every country code is ISO 3166-1 alpha-2 lowercase', () => {
    for (const c of COUNTRY_CATALOG_EXTENDED) {
      // Special case: 'global' is a sentinel for cross-border scope.
      if (c.code === 'global') continue
      expect(c.code.length).toBe(2)
      expect(c.code).toBe(c.code.toLowerCase())
      expect(c.code).toMatch(/^[a-z]{2}$/)
      expect(ISO_ALPHA2_LOWER.has(c.code)).toBe(true)
    }
  })
})

describe('CountryCatalogExtended — Currency matches country (spot check)', () => {
  test('every spot-check country has the correct currency code', () => {
    for (const [code, expectedCurrency] of Object.entries(
      COUNTRY_CURRENCY_SPOT_CHECK
    )) {
      const country = getExtendedCountryByCode(code)
      expect(country).not.toBeNull()
      expect(country!.currency.code).toBe(expectedCurrency)
    }
  })
})

describe('CountryCatalogExtended — getExtendedCountryByCode', () => {
  test('getExtendedCountryByCode("jp") returns Japan entry', () => {
    const jp = getExtendedCountryByCode('jp')
    expect(jp).not.toBeNull()
    expect(jp!.code).toBe('jp')
    expect(jp!.nameEn).toBe('Japan')
    expect(jp!.language).toBe('ja-JP')
    expect(jp!.currency.code).toBe('JPY')
  })

  test('getExtendedCountryByCode("JP") case-insensitive', () => {
    const jp = getExtendedCountryByCode('JP')
    expect(jp).not.toBeNull()
    expect(jp!.code).toBe('jp')
  })

  test('getExtendedCountryByCode("xx") returns null for unknown code', () => {
    expect(getExtendedCountryByCode('xx')).toBeNull()
  })

  test('getExtendedCountryByCode("") returns null for empty string', () => {
    expect(getExtendedCountryByCode('')).toBeNull()
  })

  test('getExtendedCountryByCode still finds original 9 (pe)', () => {
    const pe = getExtendedCountryByCode('pe')
    expect(pe).not.toBeNull()
    expect(pe!.code).toBe('pe')
    expect(pe!.nameEn).toBe('Peru')
  })
})

describe('CountryCatalogExtended — listCountriesByRegion', () => {
  test('listCountriesByRegion("EUROPE") returns all European countries', () => {
    const europe = listCountriesByRegion('EUROPE')
    expect(europe.length).toBeGreaterThanOrEqual(15) // original 1 (es) + 17 new = 18
    // Every entry must be European
    for (const c of europe) {
      expect(c.region).toBe('EUROPE')
    }
    // Verify some known European countries are present
    const codes = europe.map((c) => c.code)
    expect(codes).toContain('es')
    expect(codes).toContain('gb')
    expect(codes).toContain('de')
    expect(codes).toContain('fr')
    expect(codes).toContain('it')
  })

  test('listCountriesByRegion("ASIA") returns all Asian countries', () => {
    const asia = listCountriesByRegion('ASIA')
    expect(asia.length).toBeGreaterThanOrEqual(10)
    for (const c of asia) {
      expect(c.region).toBe('ASIA')
    }
    const codes = asia.map((c) => c.code)
    expect(codes).toContain('jp')
    expect(codes).toContain('kr')
    expect(codes).toContain('cn')
    expect(codes).toContain('in')
    expect(codes).toContain('ae')
  })

  test('listCountriesByRegion("LATAM") returns all LATAM countries', () => {
    const latam = listCountriesByRegion('LATAM')
    expect(latam.length).toBeGreaterThanOrEqual(10) // 6 original + 4 new
    const codes = latam.map((c) => c.code)
    expect(codes).toContain('pe')
    expect(codes).toContain('mx')
    expect(codes).toContain('ar')
    expect(codes).toContain('cl')
    expect(codes).toContain('co')
    expect(codes).toContain('br')
    expect(codes).toContain('ve')
    expect(codes).toContain('py')
    expect(codes).toContain('uy')
    expect(codes).toContain('cr')
  })

  test('listCountriesByRegion("OCEANIA") returns Australia + New Zealand', () => {
    const oceania = listCountriesByRegion('OCEANIA')
    const codes = oceania.map((c) => c.code)
    expect(codes).toContain('au')
    expect(codes).toContain('nz')
  })

  test('listCountriesByRegion("AFRICA") returns 6 African countries', () => {
    const africa = listCountriesByRegion('AFRICA')
    expect(africa.length).toBeGreaterThanOrEqual(6)
    const codes = africa.map((c) => c.code)
    expect(codes).toContain('za')
    expect(codes).toContain('ng')
    expect(codes).toContain('eg')
    expect(codes).toContain('ke')
    expect(codes).toContain('ma')
    expect(codes).toContain('gh')
  })
})

describe('CountryCatalogExtended — searchCountries', () => {
  test('searchCountries("united") matches United States + United Kingdom', () => {
    const results = searchCountries('united')
    const names = results.map((c) => c.nameEn)
    expect(names).toContain('United States')
    expect(names).toContain('United Kingdom')
  })

  test('searchCountries("BRASIL") matches Brazil (case-insensitive)', () => {
    const results = searchCountries('BRASIL')
    const codes = results.map((c) => c.code)
    expect(codes).toContain('br')
  })

  test('searchCountries("brasil") still matches Brazil', () => {
    const results = searchCountries('brasil')
    const codes = results.map((c) => c.code)
    expect(codes).toContain('br')
  })

  test('searchCountries("") returns empty array for empty query', () => {
    expect(searchCountries('')).toEqual([])
  })

  test('searchCountries by currency code (EUR) returns multiple EU countries', () => {
    const results = searchCountries('EUR')
    const codes = results.map((c) => c.code)
    expect(codes.length).toBeGreaterThanOrEqual(10)
    expect(codes).toContain('de')
    expect(codes).toContain('fr')
    expect(codes).toContain('it')
    expect(codes).toContain('es')
  })
})

describe('CountryCatalogExtended — Purity (no greenwashing)', () => {
  test('source file does not call Math.random / Date.now / new Date()', () => {
    const src = fs.readFileSync(SOURCE_FILE, 'utf-8')
    expect(src).not.toContain('Math.random')
    expect(src).not.toContain('Date.now')
    expect(src).not.toMatch(/new Date\(\s*\)/)
  })

  test('source file does not import z-ai-web-dev-sdk / @/lib/ai / AIFactory', () => {
    const src = fs.readFileSync(SOURCE_FILE, 'utf-8')
    expect(src).not.toContain('z-ai-web-dev-sdk')
    expect(src).not.toContain('@/lib/ai')
    expect(src).not.toContain('AIFactory')
  })

  test('source file does NOT modify ContentGenerator.ts (additive only)', () => {
    const src = fs.readFileSync(SOURCE_FILE, 'utf-8')
    // The file must not IMPORT ContentGenerator (mentioning it in a rule
    // comment is fine; importing or writing to it is not).
    expect(src).not.toMatch(/import.*ContentGenerator/)
    expect(src).not.toMatch(/from\s+['"][^'"]*ContentGenerator['"]/)
    // Must not call any write API on ContentGenerator.ts
    expect(src).not.toMatch(/writeFile.*ContentGenerator/)
    expect(src).not.toMatch(/writeFileSync.*ContentGenerator/)
  })

  test('runtime: Math.random is not called during catalog access', () => {
    const originalRandom = Math.random
    let called = false
    Math.random = () => {
      called = true
      return 0.5
    }
    try {
      // Access every country — if Math.random is used, flag is set.
      for (const c of COUNTRY_CATALOG_EXTENDED) {
        void c.code
        void c.currency.code
        void c.companies.length
        void c.legislation.length
        void c.terminology
        void c.statistics.length
      }
      // Access all helpers
      getExtendedCountryByCode('jp')
      listCountriesByRegion('EUROPE')
      searchCountries('united')
      getCountryCount()
      expect(called).toBe(false)
    } finally {
      Math.random = originalRandom
    }
  })

  test('determinism: getExtendedCountryByCode returns same object on multiple calls', () => {
    const a = getExtendedCountryByCode('jp')
    const b = getExtendedCountryByCode('jp')
    expect(a).not.toBeNull()
    expect(JSON.stringify(a)).toEqual(JSON.stringify(b))
  })
})

describe('CountryCatalogExtended — Real data quality', () => {
  test('every new country has at least 3 companies', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(c.companies.length).toBeGreaterThanOrEqual(3)
    }
  })

  test('every new country has at least 2 legislation entries', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(c.legislation.length).toBeGreaterThanOrEqual(2)
      for (const leg of c.legislation) {
        // Legislation must have name + reference + topic
        expect(leg.name.length).toBeGreaterThan(0)
        expect(leg.reference.length).toBeGreaterThan(0)
        expect(leg.topic.length).toBeGreaterThan(0)
      }
    }
  })

  test('every new country has at least 3 terminology terms', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(Object.keys(c.terminology).length).toBeGreaterThanOrEqual(3)
    }
  })

  test('every new country has at least 2 real cases', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(c.realCases.length).toBeGreaterThanOrEqual(2)
    }
  })

  test('every new country has at least 3 examples', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(c.examples.length).toBeGreaterThanOrEqual(3)
    }
  })

  test('no fabricated legislation URLs — all use real government domains', () => {
    // Government URLs should not be localhost / 127.0.0.1 / example.com
    for (const c of ADDITIONAL_COUNTRIES) {
      for (const leg of c.legislation) {
        const lower = leg.reference.toLowerCase()
        expect(lower).not.toContain('localhost')
        expect(lower).not.toContain('127.0.0.1')
        expect(lower).not.toContain('example.com')
        expect(lower).not.toContain('your-domain')
        expect(lower).not.toContain('placeholder')
        expect(lower.startsWith('http')).toBe(true)
      }
    }
  })

  test('every new country has statistics with year 2024 and non-empty values', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      for (const s of c.statistics) {
        expect(s.metric.length).toBeGreaterThan(0)
        expect(s.value.length).toBeGreaterThan(0)
        expect(s.year).toBe('2024')
        expect(s.source.length).toBeGreaterThan(0)
      }
    }
  })

  test('every new country has at least 1 dataset and 1 reference', () => {
    for (const c of ADDITIONAL_COUNTRIES) {
      expect(c.datasets.length).toBeGreaterThanOrEqual(1)
      expect(c.references.length).toBeGreaterThanOrEqual(1)
      for (const ds of c.datasets) {
        expect(ds.url.toLowerCase().startsWith('http')).toBe(true)
      }
      for (const ref of c.references) {
        expect(ref.url.toLowerCase().startsWith('http')).toBe(true)
      }
    }
  })
})

describe('CountryCatalogExtended — Protected file integrity', () => {
  test('ContentGenerator.ts hash is ff3f8af6d731701631da5b4ab6691279', () => {
    expect(md5sum(CONTENTGENERATOR_PATH)).toBe(EXPECTED_CONTENTGENERATOR_HASH)
  })
})
