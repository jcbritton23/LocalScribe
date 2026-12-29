export type DeidentifyPromptMode = 'placeholder' | 'narrative';

const MONTH_TOKEN = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*';
const NUMERIC_DATE = /\b\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/g;
const MONTH_DAY_YEAR = new RegExp(`\\b${MONTH_TOKEN}\\s+\\d{1,2},\\s+\\d{4}\\b`, 'gi');
const MONTH_DAY_YEAR_NO_COMMA = new RegExp(`\\b${MONTH_TOKEN}\\s+\\d{1,2}\\s+\\d{4}\\b`, 'gi');
const DAY_MONTH_YEAR = new RegExp(`\\b\\d{1,2}\\s+${MONTH_TOKEN}\\s+\\d{4}\\b`, 'gi');
const MONTH_YEAR = new RegExp(`\\b${MONTH_TOKEN}\\s+\\d{4}\\b`, 'gi');
const MONTH_ONLY = new RegExp(`\\b(?:in\\s+|on\\s+|during\\s+|by\\s+|since\\s+|until\\s+|through\\s+)?${MONTH_TOKEN}\\b`, 'gi');
const MONTH_RANGE = new RegExp(`\\b${MONTH_TOKEN}\\s+\\d{1,2}\\s*[–-]\\s*${MONTH_TOKEN}\\s+\\d{1,2},\\s+\\d{4}\\b`, 'gi');
const MONTH_DAY_RANGE_SAME_MONTH = new RegExp(`\\b${MONTH_TOKEN}\\s+\\d{1,2}\\s*[–-]\\s*\\d{1,2},\\s+\\d{4}\\b`, 'gi');
const AGE_YEARS_MONTHS = /\b\d{1,3}\s+years?,\s+\d{1,2}\s+months?\b/gi;
const AGE_HYPHENATED = /\b\d{1,3}(?:-\d{1,2})?\s*-\s*year-old\b/gi;
const ZIP_CODE = /\b\d{5}(?:-\d{4})?\b/g;
const LICENSE_NUMBER = /\b(?:License(?:d)?(?: Clinical)?(?: Psychologist)?|Lic(?:ense)?|License No\.?|Lic\. No\.?|#)\s*[:#-]?\s*[A-Z]{1,3}-?\d{3,10}\b/gi;
const FAX_LABEL = /\bFax\s*:\s*(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/gi;
const UNIT_FRAGMENT = /\b(?:Apartment|Apt\.?|Suite|Ste\.?|Unit|#)\s*[A-Z0-9-]+\b/gi;
const PO_BOX = /\bP\.?\s*O\.?\s*Box\s+\d+\b/gi;

function preserveYearIfPresent(match: string, fallback: string): string {
  const yearMatch = match.match(/\b(19|20)\d{2}\b/);
  return yearMatch ? yearMatch[0] : fallback;
}

function replaceAll(text: string, patterns: RegExp[], replacement: string): string {
  let out = text;
  for (const pattern of patterns) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function prestripDeidentifyPromptText(
  text: string | undefined,
  mode: DeidentifyPromptMode,
): string {
  if (!text) return '';

  const replacements = mode === 'placeholder'
    ? {
        dateOfBirth: '[DATE OF BIRTH]',
        date: '[DATE]',
        age: '[AGE]',
        phone: '[PHONE]',
        email: '[EMAIL]',
        id: '[ID]',
        address: '[ADDRESS]',
        zip: '[ZIP]',
        license: '[LICENSE]',
        unit: '[UNIT]',
      }
    : {
        dateOfBirth: 'date of birth removed',
        date: 'date removed',
        age: 'age removed',
        phone: 'phone removed',
        email: 'email removed',
        id: 'identifier removed',
        address: 'address removed',
        zip: 'ZIP removed',
        license: 'license removed',
        unit: 'unit removed',
      };

  let stripped = text;

  stripped = replaceAll(
    stripped,
    [
      /\b(?:DOB|D\.O\.B\.|Date of Birth)\s*[:\-]?\s*\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/gi,
      new RegExp(`\\b(?:DOB|D\\.O\\.B\\.|Date of Birth)\\s*[:\\-]?\\s*${MONTH_TOKEN}\\s+\\d{1,2},\\s+\\d{4}\\b`, 'gi'),
      new RegExp(`\\b(?:DOB|D\\.O\\.B\\.|Date of Birth)\\s*[:\\-]?\\s*${MONTH_TOKEN}\\s+\\d{1,2}\\s+\\d{4}\\b`, 'gi'),
      new RegExp(`\\b(?:DOB|D\\.O\\.B\\.|Date of Birth)\\s*[:\\-]?\\s*\\d{1,2}\\s+${MONTH_TOKEN}\\s+\\d{4}\\b`, 'gi'),
      new RegExp(`\\b(?:DOB|D\\.O\\.B\\.|Date of Birth)\\s*[:\\-]?\\s*${MONTH_TOKEN}\\s+\\d{4}\\b`, 'gi'),
    ],
    replacements.dateOfBirth,
  );

  if (mode === 'placeholder') {
    stripped = replaceAll(
      stripped,
      [
        MONTH_RANGE,
        MONTH_DAY_RANGE_SAME_MONTH,
        NUMERIC_DATE,
        MONTH_DAY_YEAR,
        MONTH_DAY_YEAR_NO_COMMA,
        DAY_MONTH_YEAR,
        MONTH_YEAR,
        MONTH_ONLY,
      ],
      replacements.date,
    );
  } else {
    stripped = stripped
      .replace(MONTH_RANGE, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(MONTH_DAY_RANGE_SAME_MONTH, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(NUMERIC_DATE, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(MONTH_DAY_YEAR, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(MONTH_DAY_YEAR_NO_COMMA, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(DAY_MONTH_YEAR, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(MONTH_YEAR, (match) => preserveYearIfPresent(match, replacements.date))
      .replace(MONTH_ONLY, replacements.date);
  }

  stripped = replaceAll(
    stripped,
    [
      FAX_LABEL,
      /\b(?:\+?1[\s.-]?)?(?:\(?\d{3}\)?[\s.-]?)\d{3}[\s.-]?\d{4}\b/g,
    ],
    replacements.phone,
  );

  stripped = replaceAll(
    stripped,
    [
      /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
    ],
    replacements.email,
  );

  stripped = replaceAll(
    stripped,
    [
      /\b(?:MRN|Patient ID|Account Number|Acct(?:ount)? No\.?|ID)\s*[:#-]?\s*[A-Z0-9-]{4,}\b/gi,
      LICENSE_NUMBER,
    ],
    replacements.id,
  );

  stripped = replaceAll(
    stripped,
    [
      PO_BOX,
      /\b\d{1,5}\s+[A-Z0-9][A-Za-z0-9.\-]*(?:\s+[A-Z0-9][A-Za-z0-9.\-]*){1,5}\s(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Terrace|Ter)\b/gi,
    ],
    replacements.address,
  );

  stripped = replaceAll(
    stripped,
    [
      ZIP_CODE,
    ],
    replacements.zip,
  );

  stripped = replaceAll(
    stripped,
    [
      AGE_YEARS_MONTHS,
      AGE_HYPHENATED,
    ],
    replacements.age,
  );

  stripped = replaceAll(
    stripped,
    [
      UNIT_FRAGMENT,
    ],
    replacements.unit,
  );

  return stripped;
}
