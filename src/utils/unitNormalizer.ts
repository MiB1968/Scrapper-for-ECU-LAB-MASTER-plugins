import type { AutomotiveRecord, NormalizedUnitEntry } from '../types/automotive';

export type UnitDisplaySystem = 'dual' | 'si' | 'imperial';

const roundNum = (n: number, decimals = 2): number => {
  const factor = Math.pow(10, decimals);
  return Math.round(n * factor) / factor;
};

const formatVal = (val: number | [number, number], unit: string): string => {
  if (Array.isArray(val)) {
    return `${val[0].toLocaleString('en-US')}–${val[1].toLocaleString('en-US')} ${unit}`;
  }
  return `${val.toLocaleString('en-US')} ${unit}`;
};

interface ConversionResult {
  quantity: NormalizedUnitEntry['quantity'];
  si_value: number | [number, number];
  si_unit: string;
  imperial_value: number | [number, number] | null;
  imperial_unit: string | null;
  original_fragment: string;
}

function convertRangeOrSingle(
  low: number,
  high: number | null,
  fn: (v: number) => number,
  decimals = 2
): number | [number, number] {
  if (high === null) return roundNum(fn(low), decimals);
  return [roundNum(fn(low), decimals), roundNum(fn(high), decimals)];
}

/**
 * Parses a single measurement phrase (pressure, temperature, resistance, voltage, current, frequency, time)
 * and computes lossless SI + Imperial normalized values while preserving original source text.
 */
export function parseAutomotiveMeasurement(rawText: string): ConversionResult | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.replace(/,/g, '');

  // 1. Pressure: kPa, MPa, bar, psi, inHg
  const pressureMatch = cleaned.match(
    /(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(kpa|mpa|bar|psi|inhg)\b/i
  );
  if (pressureMatch) {
    const low = parseFloat(pressureMatch[1]);
    const high = pressureMatch[2] !== undefined ? parseFloat(pressureMatch[2]) : null;
    const u = pressureMatch[3].toLowerCase();
    const toKpa = (v: number) => {
      if (u === 'kpa') return v;
      if (u === 'mpa') return v * 1000;
      if (u === 'bar') return v * 100;
      if (u === 'psi') return v * 6.89476;
      if (u === 'inhg') return v * 3.38639;
      return v;
    };
    const toPsi = (v: number) => toKpa(v) * 0.145038;
    return {
      quantity: 'pressure',
      si_value: convertRangeOrSingle(low, high, toKpa, 1),
      si_unit: 'kPa',
      imperial_value: convertRangeOrSingle(low, high, toPsi, 1),
      imperial_unit: 'psi',
      original_fragment: pressureMatch[0].trim(),
    };
  }

  // 2. Temperature: °C, C, °F, F
  const tempMatch = cleaned.match(
    /(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(?:°\s*([cf])|\bdeg\s*([cf]))\b/i
  );
  if (tempMatch) {
    const low = parseFloat(tempMatch[1]);
    const high = tempMatch[2] !== undefined ? parseFloat(tempMatch[2]) : null;
    const u = (tempMatch[3] || tempMatch[4]).toLowerCase();
    const toC = (v: number) => (u === 'c' ? v : ((v - 32) * 5) / 9);
    const toF = (v: number) => (u === 'f' ? v : (v * 9) / 5 + 32);
    return {
      quantity: 'temperature',
      si_value: convertRangeOrSingle(low, high, toC, 1),
      si_unit: '°C',
      imperial_value: convertRangeOrSingle(low, high, toF, 1),
      imperial_unit: '°F',
      original_fragment: tempMatch[0].trim(),
    };
  }

  // 3. Resistance: MΩ, kΩ, Ω, kohm, ohm
  const resMatch = cleaned.match(
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(mω|kω|ω|mohm|kohm|ohms?)/i
  );
  if (resMatch) {
    const low = parseFloat(resMatch[1]);
    const high = resMatch[2] !== undefined ? parseFloat(resMatch[2]) : null;
    const u = resMatch[3].toLowerCase();
    const mult = u.startsWith('m') ? 1_000_000 : u.startsWith('k') ? 1_000 : 1;
    const toOhms = (v: number) => v * mult;
    const toKOhms = (v: number) => (v * mult) / 1000;
    const showKOhm = low * mult >= 1000;
    return {
      quantity: 'resistance',
      si_value: convertRangeOrSingle(low, high, toOhms, mult === 1 ? 2 : 1),
      si_unit: 'Ω',
      imperial_value: showKOhm ? convertRangeOrSingle(low, high, toKOhms, 3) : null,
      imperial_unit: showKOhm ? 'kΩ' : null,
      original_fragment: resMatch[0].trim(),
    };
  }

  // 4. Voltage: mVpp, Vpp, mV, V
  const voltMatch = cleaned.match(
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(mvpp|vpp|mv|v)\b/i
  );
  if (voltMatch) {
    const low = parseFloat(voltMatch[1]);
    const high = voltMatch[2] !== undefined ? parseFloat(voltMatch[2]) : null;
    const u = voltMatch[3].toLowerCase();
    const isMilli = u.startsWith('m');
    const isPp = u.endsWith('pp');
    const toV = (v: number) => (isMilli ? v * 0.001 : v);
    const toMv = (v: number) => (isMilli ? v : v * 1000);
    return {
      quantity: 'voltage',
      si_value: convertRangeOrSingle(low, high, toV, 3),
      si_unit: isPp ? 'Vpp' : 'V',
      imperial_value: convertRangeOrSingle(low, high, toMv, 1),
      imperial_unit: isPp ? 'mVpp' : 'mV',
      original_fragment: voltMatch[0].trim(),
    };
  }

  // 5. Current: mA, A
  const ampMatch = cleaned.match(/(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(ma|a)\b/i);
  if (ampMatch) {
    const low = parseFloat(ampMatch[1]);
    const high = ampMatch[2] !== undefined ? parseFloat(ampMatch[2]) : null;
    const u = ampMatch[3].toLowerCase();
    const toA = (v: number) => (u === 'ma' ? v * 0.001 : v);
    const toMa = (v: number) => (u === 'ma' ? v : v * 1000);
    return {
      quantity: 'current',
      si_value: convertRangeOrSingle(low, high, toA, 3),
      si_unit: 'A',
      imperial_value: convertRangeOrSingle(low, high, toMa, 1),
      imperial_unit: 'mA',
      original_fragment: ampMatch[0].trim(),
    };
  }

  // 6. Frequency: kHz, Hz
  const freqMatch = cleaned.match(/(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(khz|hz)\b/i);
  if (freqMatch) {
    const low = parseFloat(freqMatch[1]);
    const high = freqMatch[2] !== undefined ? parseFloat(freqMatch[2]) : null;
    const u = freqMatch[3].toLowerCase();
    const toHz = (v: number) => (u === 'khz' ? v * 1000 : v);
    const toKhz = (v: number) => (u === 'khz' ? v : v / 1000);
    return {
      quantity: 'frequency',
      si_value: convertRangeOrSingle(low, high, toHz, 2),
      si_unit: 'Hz',
      imperial_value: convertRangeOrSingle(low, high, toKhz, 3),
      imperial_unit: 'kHz',
      original_fragment: freqMatch[0].trim(),
    };
  }

  // 7. Time / Pulse Width: µs, us, ms
  const timeMatch = cleaned.match(/(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(µs|us|ms)\b/i);
  if (timeMatch) {
    const low = parseFloat(timeMatch[1]);
    const high = timeMatch[2] !== undefined ? parseFloat(timeMatch[2]) : null;
    const u = timeMatch[3].toLowerCase();
    const toMs = (v: number) => (u === 'ms' ? v : v * 0.001);
    const toUs = (v: number) => (u === 'ms' ? v * 1000 : v);
    return {
      quantity: 'time',
      si_value: convertRangeOrSingle(low, high, toMs, 3),
      si_unit: 'ms',
      imperial_value: convertRangeOrSingle(low, high, toUs, 1),
      imperial_unit: 'µs',
      original_fragment: timeMatch[0].trim(),
    };
  }

  return null;
}

/**
 * Extracts ALL inline automotive unit conversions inside a string (for example,
 * "2.32 to 2.59 kΩ at 20 °C" produces both Resistance (Ω) AND Temperature (°C <-> °F),
 * and "304–343 kPa" produces both kPa and PSI).
 */
export function extractAllMeasurementsFromText(rawText: string): NormalizedUnitEntry[] {
  if (!rawText || typeof rawText !== 'string') return [];
  const cleaned = rawText.replace(/,/g, '');
  const results: NormalizedUnitEntry[] = [];
  const seen = new Set<string>();

  const patterns: RegExp[] = [
    /(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(?:kpa|mpa|bar|psi|inhg)\b/gi,
    /(-?\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(-?\d+(?:\.\d+)?))?\s*(?:°\s*[cf]|\bdeg\s*[cf])\b/gi,
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:mω|kω|ω|mohm|kohm|ohms?)/gi,
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:mvpp|vpp|mv|v)\b/gi,
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:ma|a)\b/gi,
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:khz|hz)\b/gi,
    /(\d+(?:\.\d+)?)(?:\s*(?:to|-|–)\s*(\d+(?:\.\d+)?))?\s*(?:µs|us|ms)\b/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(cleaned)) !== null) {
      const frag = match[0].trim();
      const parsed = parseAutomotiveMeasurement(frag);
      if (!parsed) continue;
      const key = `${parsed.quantity}:${parsed.si_value}:${parsed.si_unit}`;
      if (seen.has(key)) continue;
      seen.add(key);

      results.push({
        value: parsed.si_value,
        unit: parsed.si_unit,
        original: frag,
        quantity: parsed.quantity,
        si_value: parsed.si_value,
        si_unit: parsed.si_unit,
        imperial_value: parsed.imperial_value,
        imperial_unit: parsed.imperial_unit,
        formatted_si: formatVal(parsed.si_value, parsed.si_unit),
        formatted_imperial:
          parsed.imperial_value !== null && parsed.imperial_unit
            ? formatVal(parsed.imperial_value, parsed.imperial_unit)
            : null,
      });
    }
  }

  return results;
}

/**
 * Normalizes all automotive technical specifications and expected measurements on a record
 * during ingestion without mutating or destroying any original unit strings.
 */
export function normalizeAutomotiveSpecs(
  specs: Record<string, unknown>,
  expectedMeasurements?: Array<{ condition: string; parameter: string; expected_value: string; unit: string | null }>
): Record<string, NormalizedUnitEntry> {
  const normalized: Record<string, NormalizedUnitEntry> = {};

  const targetKeys = [
    'operating_voltage',
    'reference_voltage',
    'resistance',
    'signal_voltage',
    'frequency',
    'duty_cycle',
    'current_consumption',
    'ground_voltage_drop_limit',
    'coil_primary_resistance',
    'coil_secondary_resistance',
    'injector_resistance',
    'relay_coil_resistance',
    'measurement_conditions',
  ];

  for (const key of targetKeys) {
    const raw = specs[key];
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const found = extractAllMeasurementsFromText(raw);
    found.forEach((entry, idx) => {
      const mapKey = idx === 0 ? key : `${key}_${entry.quantity ?? idx}`;
      if (!normalized[mapKey]) {
        normalized[mapKey] = {
          ...entry,
          original: raw,
        };
      }
    });
  }

  if (Array.isArray(expectedMeasurements)) {
    expectedMeasurements.forEach((m, idx) => {
      const combined = `${m.expected_value} ${m.unit ?? ''} (${m.condition})`.trim();
      const found = extractAllMeasurementsFromText(combined);
      found.forEach((entry, subIdx) => {
        const slug = m.parameter.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 28);
        const mapKey = `meas_${slug || idx}_${entry.quantity ?? subIdx}`;
        if (!normalized[mapKey]) {
          normalized[mapKey] = {
            ...entry,
            original: `${m.expected_value} ${m.unit ?? ''}`.trim(),
          };
        }
      });
    });
  }

  return normalized;
}

export function normalizeRecordInPlace(record: AutomotiveRecord): AutomotiveRecord {
  record.technical_specifications.normalized_units = normalizeAutomotiveSpecs(
    record.technical_specifications as unknown as Record<string, unknown>,
    record.expected_measurements
  );
  return record;
}

export function formatNormalizedBadgeText(
  entry: NormalizedUnitEntry,
  system: UnitDisplaySystem
): string {
  const siText = entry.formatted_si ?? formatVal(entry.value, entry.unit);
  const impText = entry.formatted_imperial ?? null;

  if (system === 'si') return siText;
  if (system === 'imperial') return impText ?? siText;
  return impText && impText !== siText ? `${siText} · ${impText}` : siText;
}
