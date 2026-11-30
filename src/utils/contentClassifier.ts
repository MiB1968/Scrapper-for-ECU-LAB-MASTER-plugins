import type { AutomotiveRecord } from '../types/automotive';

export type TrustClassificationTier = 'OEM Verified' | 'Unverified' | 'Low Rating';

export interface StructuredFolderPath {
  brand: string;
  model: string;
  yearModel: string;
  tier: TrustClassificationTier;
  fullPath: string;
}

export interface RecordTrustClassification {
  recordId: string;
  tier: TrustClassificationTier;
  score: number;
  supportingEvidence: string[];
  folderPath: StructuredFolderPath;
  classifiedAt: string;
}

export interface ClassifiedYearModelNode {
  yearModel: string;
  records: Array<{
    record: AutomotiveRecord;
    classification: RecordTrustClassification;
  }>;
  counts: Record<TrustClassificationTier, number>;
}

export interface ClassifiedModelNode {
  model: string;
  yearModels: ClassifiedYearModelNode[];
  totalRecords: number;
  counts: Record<TrustClassificationTier, number>;
}

export interface ClassifiedBrandNode {
  brand: string;
  models: ClassifiedModelNode[];
  totalRecords: number;
  counts: Record<TrustClassificationTier, number>;
}

export interface StructuredDatabaseTree {
  brands: ClassifiedBrandNode[];
  totalRecords: number;
  counts: Record<TrustClassificationTier, number>;
  classificationsById: Record<string, RecordTrustClassification>;
}

function sanitizeDriveFolderName(raw: string | null | undefined, fallback: string): string {
  if (!raw || !raw.trim()) return fallback;
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function resolveVehicleFolderSegments(record: AutomotiveRecord): {
  brand: string;
  model: string;
  yearModel: string;
} {
  const rawBrand = record.vehicle.manufacturer || record.vehicle.brand;
  const brand = sanitizeDriveFolderName(rawBrand, 'Generic & Unspecified');

  const rawModel = record.vehicle.model;
  const model = sanitizeDriveFolderName(rawModel, 'General Model');

  const yStart = record.vehicle.year_start;
  const yEnd = record.vehicle.year_end;
  let yearLabel = 'All Years';
  if (typeof yStart === 'number' && Number.isFinite(yStart)) {
    if (typeof yEnd === 'number' && Number.isFinite(yEnd) && yEnd !== yStart) {
      yearLabel = `${yStart}-${yEnd}`;
    } else {
      yearLabel = String(yStart);
    }
  } else if (typeof yEnd === 'number' && Number.isFinite(yEnd)) {
    yearLabel = String(yEnd);
  }
  const yearModel = sanitizeDriveFolderName(yearLabel, 'All Years');

  return { brand, model, yearModel };
}

function countNonNullTechnicalSpecs(record: AutomotiveRecord): number {
  const s = record.technical_specifications;
  const fields: Array<string | null | undefined> = [
    s.operating_voltage,
    s.reference_voltage,
    s.resistance,
    s.signal_voltage,
    s.frequency,
    s.duty_cycle,
    s.waveform_type,
    s.measurement_conditions,
    s.continuity,
    s.current_consumption,
    s.ground_voltage_drop_limit,
    s.coil_primary_resistance,
    s.coil_secondary_resistance,
    s.injector_resistance,
    s.fuse_rating,
    s.relay_coil_resistance,
    s.ecu_driver_max_current,
    s.diagnostic_protocol,
    s.firing_order,
    s.idle_rpm,
  ];
  return fields.filter((val) => typeof val === 'string' && val.trim().length > 0).length;
}

function extractDomainFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.hostname;
  } catch {
    return null;
  }
}

/**
 * Deterministically analyzes an AutomotiveRecord using traceable provenance,
 * verification status, technical depth, and data quality indicators—zero fabrication.
 */
export function classifyAutomotiveRecord(record: AutomotiveRecord): RecordTrustClassification {
  const evidence: string[] = [];
  let score = 0;

  const sourceTier = record.source?.source_tier ?? 'generic_guidance';
  const verificationStatus = record.data_quality?.verification_status ?? 'unverified';
  const confidence = record.data_quality?.confidence_score;
  const completeness = record.data_quality?.completeness;
  const validationErrors = record.data_quality?.validation_errors ?? [];

  const sourceDomain = extractDomainFromUrl(record.source?.source_url);
  const specCount = countNonNullTechnicalSpecs(record);
  const pinCount = record.pin_configuration?.length ?? 0;
  const stepCount = record.diagnostic_procedure?.length ?? 0;
  const measurementCount = record.expected_measurements?.length ?? 0;
  const hasWaveform = Boolean(record.waveform_profile?.normal_waveform_description);
  const hasDtc = Boolean(record.dtc_details?.obd2_code);
  const hasProcedureMeta = Boolean(record.procedure_metadata?.pass_criteria);
  const hasVehicleIdentity = Boolean(
    record.vehicle?.manufacturer || record.vehicle?.model || record.vehicle?.engine_code
  );

  // 1. Source Provenance Tier Evidence
  if (sourceTier === 'oem_verified') {
    score += 42;
    evidence.push(
      `Source tier is OEM Verified (${record.source.source_name || 'Manufacturer Documentation'}${
        sourceDomain ? ` · ${sourceDomain}` : ''
      }).`
    );
  } else if (sourceTier === 'aftermarket_reference') {
    score += 24;
    evidence.push(
      `Source tier is Aftermarket Reference (${record.source.source_name || sourceDomain || 'Independent Reference'}) — not factory OEM.`
    );
  } else if (sourceTier === 'generic_guidance') {
    score += 10;
    evidence.push(
      `Source tier is Generic Guidance (${record.source.source_name || sourceDomain || 'General Automotive Guide'}).`
    );
  } else {
    score += 5;
    evidence.push('Source tier is AI Interpretation — requires OEM verification.');
  }

  // 2. Verification Status Evidence
  if (verificationStatus === 'verified') {
    score += 24;
    evidence.push('Data quality status is Verified with traceable attribution.');
  } else if (verificationStatus === 'partially_verified') {
    score += 14;
    evidence.push('Data quality status is Partially Verified (some measurements await confirmation).');
  } else if (verificationStatus === 'conflict_flagged') {
    score -= 22;
    evidence.push('Flagged with an unresolved specification conflict against another source.');
  } else {
    score += 4;
    evidence.push('Data quality status is currently Unverified.');
  }

  // 3. Source URL & Document Attribution
  if (record.source?.source_url && /^https?:\/\//i.test(record.source.source_url)) {
    score += 8;
    evidence.push(
      `Traceable source URL preserved (${sourceDomain || record.source.source_url})${
        record.source.publication_date ? `, published ${record.source.publication_date}` : ''
      }.`
    );
  } else {
    score -= 10;
    evidence.push('Missing traceable HTTP/HTTPS source URL in provenance metadata.');
  }

  // 4. Confidence & Completeness Telemetry
  if (typeof confidence === 'number' && Number.isFinite(confidence)) {
    if (confidence >= 0.8) {
      score += 10;
      evidence.push(`High extraction confidence score (${(confidence * 100).toFixed(0)}%).`);
    } else if (confidence >= 0.55) {
      score += 5;
      evidence.push(`Moderate extraction confidence score (${(confidence * 100).toFixed(0)}%).`);
    } else {
      score -= 12;
      evidence.push(`Low extraction confidence score (${(confidence * 100).toFixed(0)}%).`);
    }
  } else {
    evidence.push('Confidence score is not recorded (null).');
  }

  if (typeof completeness === 'number' && Number.isFinite(completeness)) {
    if (completeness >= 0.7) {
      score += 8;
      evidence.push(`Strong field completeness (${(completeness * 100).toFixed(0)}%).`);
    } else if (completeness >= 0.45) {
      score += 4;
      evidence.push(`Partial field completeness (${(completeness * 100).toFixed(0)}%).`);
    } else {
      score -= 10;
      evidence.push(`Sparse field completeness (${(completeness * 100).toFixed(0)}%).`);
    }
  }

  // 5. Technical Content Depth Evidence
  const contentSignals: string[] = [];
  if (specCount > 0) contentSignals.push(`${specCount} electrical spec${specCount === 1 ? '' : 's'}`);
  if (pinCount > 0) contentSignals.push(`${pinCount} pinout terminal${pinCount === 1 ? '' : 's'}`);
  if (stepCount > 0) contentSignals.push(`${stepCount} diagnostic step${stepCount === 1 ? '' : 's'}`);
  if (measurementCount > 0) {
    contentSignals.push(`${measurementCount} expected measurement${measurementCount === 1 ? '' : 's'}`);
  }
  if (hasWaveform) contentSignals.push('oscilloscope waveform profile');
  if (hasDtc) contentSignals.push(`OBD-II DTC ${record.dtc_details?.obd2_code}`);
  if (hasProcedureMeta) contentSignals.push('pass/fail test criteria');

  if (contentSignals.length > 0) {
    score += Math.min(14, contentSignals.length * 4);
    evidence.push(`Documented technical content: ${contentSignals.join(', ')}.`);
  } else {
    score -= 14;
    evidence.push('No concrete electrical specifications, pinouts, measurements, or procedures documented.');
  }

  if (hasVehicleIdentity) {
    score += 4;
  } else {
    evidence.push('No specific vehicle brand/model/engine applicability specified (generic reference).');
  }

  if (validationErrors.length > 0) {
    score -= 20;
    evidence.push(`Schema validation issues detected (${validationErrors.length}): ${validationErrors[0]}.`);
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));

  // Determine Final Classification Tier
  let tier: TrustClassificationTier;
  const hasSevereQualityIssue =
    verificationStatus === 'conflict_flagged' ||
    validationErrors.length > 0 ||
    (typeof confidence === 'number' && confidence < 0.45) ||
    (typeof completeness === 'number' && completeness < 0.35) ||
    contentSignals.length === 0;

  if (
    !hasSevereQualityIssue &&
    sourceTier === 'oem_verified' &&
    verificationStatus === 'verified' &&
    clampedScore >= 72
  ) {
    tier = 'OEM Verified';
  } else if (hasSevereQualityIssue || clampedScore < 42 || sourceTier === 'ai_interpretation') {
    tier = 'Low Rating';
  } else {
    tier = 'Unverified';
  }

  const { brand, model, yearModel } = resolveVehicleFolderSegments(record);
  const fullPath = `AutoElectric Lab Pro Database / ${brand} / ${model} / ${yearModel} / ${tier}`;

  return {
    recordId: record.record_id,
    tier,
    score: clampedScore,
    supportingEvidence: evidence,
    folderPath: {
      brand,
      model,
      yearModel,
      tier,
      fullPath,
    },
    classifiedAt: new Date().toISOString(),
  };
}

export function buildStructuredDatabaseTree(records: AutomotiveRecord[]): StructuredDatabaseTree {
  const counts: Record<TrustClassificationTier, number> = {
    'OEM Verified': 0,
    Unverified: 0,
    'Low Rating': 0,
  };
  const classificationsById: Record<string, RecordTrustClassification> = {};

  const brandMap = new Map<
    string,
    Map<
      string,
      Map<
        string,
        Array<{ record: AutomotiveRecord; classification: RecordTrustClassification }>
      >
    >
  >();

  for (const record of records) {
    const classification = classifyAutomotiveRecord(record);
    classificationsById[record.record_id] = classification;
    counts[classification.tier] += 1;

    const { brand, model, yearModel } = classification.folderPath;
    if (!brandMap.has(brand)) brandMap.set(brand, new Map());
    const modelMap = brandMap.get(brand)!;
    if (!modelMap.has(model)) modelMap.set(model, new Map());
    const yearMap = modelMap.get(model)!;
    if (!yearMap.has(yearModel)) yearMap.set(yearModel, []);
    yearMap.get(yearModel)!.push({ record, classification });
  }

  const brands: ClassifiedBrandNode[] = Array.from(brandMap.entries())
    .sort(([a], [b]) => {
      if (a === 'Generic & Unspecified') return 1;
      if (b === 'Generic & Unspecified') return -1;
      return a.localeCompare(b);
    })
    .map(([brand, modelMap]) => {
      const brandCounts: Record<TrustClassificationTier, number> = {
        'OEM Verified': 0,
        Unverified: 0,
        'Low Rating': 0,
      };
      let brandTotal = 0;

      const models: ClassifiedModelNode[] = Array.from(modelMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([model, yearMap]) => {
          const modelCounts: Record<TrustClassificationTier, number> = {
            'OEM Verified': 0,
            Unverified: 0,
            'Low Rating': 0,
          };
          let modelTotal = 0;

          const yearModels: ClassifiedYearModelNode[] = Array.from(yearMap.entries())
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([yearModel, items]) => {
              const yearCounts: Record<TrustClassificationTier, number> = {
                'OEM Verified': 0,
                Unverified: 0,
                'Low Rating': 0,
              };
              for (const item of items) {
                yearCounts[item.classification.tier] += 1;
                modelCounts[item.classification.tier] += 1;
                brandCounts[item.classification.tier] += 1;
              }
              modelTotal += items.length;
              brandTotal += items.length;
              return {
                yearModel,
                records: items,
                counts: yearCounts,
              };
            });

          return {
            model,
            yearModels,
            totalRecords: modelTotal,
            counts: modelCounts,
          };
        });

      return {
        brand,
        models,
        totalRecords: brandTotal,
        counts: brandCounts,
      };
    });

  return {
    brands,
    totalRecords: records.length,
    counts,
    classificationsById,
  };
}
