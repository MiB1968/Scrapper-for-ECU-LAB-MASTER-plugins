export type RecordType =
  | 'vehicle_identification'
  | 'ecu_pinout'
  | 'sensor_specification'
  | 'oscilloscope_waveform'
  | 'component_specification'
  | 'dtc_record'
  | 'diagnostic_procedure';

export type SourceTier =
  | 'oem_verified'
  | 'aftermarket_reference'
  | 'generic_guidance'
  | 'ai_interpretation';

export type VerificationStatus =
  | 'verified'
  | 'partially_verified'
  | 'unverified'
  | 'conflict_flagged';

export interface VehicleInfo {
  manufacturer: string | null;
  brand?: string | null;
  model: string | null;
  generation?: string | null;
  year_start: number | null;
  year_end: number | null;
  engine_code: string | null;
  engine_displacement: string | null;
  fuel_type: string | null;
  transmission_type?: string | null;
  ecu_manufacturer?: string | null;
  ecu_model?: string | null;
  ecu_part_number?: string | null;
}

export interface ComponentInfo {
  name: string | null;
  manufacturer: string | null;
  part_number: string | null;
  component_type: string | null;
  connector_id?: string | null;
  total_pins?: number | null;
  sensing_principle?: string | null;
}

export interface NormalizedUnitEntry {
  value: number | [number, number];
  unit: string;
  original: string;
  quantity?: 'pressure' | 'temperature' | 'resistance' | 'voltage' | 'current' | 'frequency' | 'time';
  si_value?: number | [number, number];
  si_unit?: string;
  imperial_value?: number | [number, number] | null;
  imperial_unit?: string | null;
  formatted_si?: string;
  formatted_imperial?: string | null;
}

export interface TechnicalSpecifications {
  operating_voltage: string | null;
  reference_voltage: string | null;
  resistance: string | null;
  signal_voltage: string | null;
  frequency: string | null;
  duty_cycle: string | null;
  waveform_type: string | null;
  measurement_conditions: string | null;
  continuity?: string | null;
  current_consumption?: string | null;
  ground_voltage_drop_limit?: string | null;
  coil_primary_resistance?: string | null;
  coil_secondary_resistance?: string | null;
  injector_resistance?: string | null;
  fuse_rating?: string | null;
  relay_coil_resistance?: string | null;
  ecu_driver_max_current?: string | null;
  diagnostic_protocol?: string | null;
  firing_order?: string | null;
  idle_rpm?: string | null;
  communication_buses?: string[];
  normalized_units?: Record<string, NormalizedUnitEntry> | null;
}

export interface PinEntry {
  connector_id?: string;
  pin_number?: string;
  pin?: string;
  terminal_id?: string;
  terminal?: string | null;
  wire_color?: string | null;
  wire_gauge?: string | null;
  function: string;
  circuit_group?:
    | 'power_kl30'
    | 'ignition_kl15'
    | 'ground'
    | 'sensor_reference'
    | 'sensor_signal'
    | 'actuator_control'
    | 'communication_can'
    | 'communication_kline'
    | 'communication_lin';
  expected_voltage?: string | null;
  expected_voltage_koeo?: string | null;
  expected_voltage_idle?: string | null;
  wiring_connection?: string | null;
}

export interface ExpectedMeasurement {
  condition: string;
  parameter: string;
  expected_value: string;
  unit: string | null;
}

export interface WaveformProfile {
  signal_type:
    | 'ckp_inductive'
    | 'ckp_hall'
    | 'cmp_hall'
    | 'ckp_cmp_sync'
    | 'injector_control'
    | 'ignition_primary'
    | 'alternator_ripple'
    | 'can_bus'
    | 'lin_bus'
    | 'pwm_actuator'
    | 'oxygen_sensor'
    | 'maf_map_signal';
  expected_amplitude: string | null;
  frequency: string | null;
  duty_cycle: string | null;
  time_base: string | null;
  voltage_scale: string | null;
  coupling?: string | null;
  trigger_edge?: string | null;
  trigger_level?: string | null;
  normal_waveform_description: string;
  abnormal_waveform_characteristics: string[];
}

export interface DtcDetails {
  obd2_code: string;
  manufacturer_code: string | null;
  description: string;
  severity?: 'critical' | 'high' | 'medium' | 'low';
  possible_causes: string[];
  required_tools: string[];
  repair_verification_procedure: string[];
  related_components: string[];
}

export interface ProcedureMetadata {
  test_method:
    | 'multimeter_voltage'
    | 'voltage_drop'
    | 'resistance_continuity'
    | 'oscilloscope_capture'
    | 'sensor_simulation'
    | 'actuator_bench_test'
    | 'ecu_power_ground_verification'
    | 'circuit_fault_isolation';
  required_instruments: string[];
  safety_precautions: string[];
  pass_criteria: string;
  fail_criteria: string;
}

export interface SourceProvenance {
  source_name: string | null;
  source_url: string | null;
  document_title: string | null;
  publication_date: string | null;
  license: string | null;
  extracted_at: string | null;
  source_tier: SourceTier;
}

export interface DataQuality {
  verification_status: VerificationStatus;
  confidence_score: number | null;
  completeness: number | null;
  validation_errors: string[];
}

export interface AiIngestion {
  ready: boolean;
  embedding_text: string | null;
  tags: string[];
  search_keywords: string[];
  related_record_ids: string[];
}

export interface FieldProvenanceEntry {
  field_path: string;
  value_preview: string;
  source_url: string | null;
  document_title: string | null;
  document_type: 'html' | 'pdf' | 'json' | 'csv';
  extraction_method: 'gemini_hybrid' | 'html_fallback' | 'structured_json' | 'csv_table' | 'pdf_text' | 'manual_verified';
  extracted_at: string;
  raw_excerpt: string | null;
}

export interface AutomotiveRecord {
  schema_version: string;
  record_id: string;
  record_type: RecordType;
  category: string;
  vehicle: VehicleInfo;
  component: ComponentInfo;
  technical_specifications: TechnicalSpecifications;
  waveform_profile?: WaveformProfile;
  dtc_details?: DtcDetails;
  procedure_metadata?: ProcedureMetadata;
  pin_configuration: PinEntry[];
  diagnostic_procedure: string[];
  expected_measurements: ExpectedMeasurement[];
  failure_symptoms: string[];
  related_dtcs: string[];
  diagnostic_interpretation: string[];
  source: SourceProvenance;
  data_quality: DataQuality;
  ai_ingestion: AiIngestion;
  field_provenance?: Record<string, FieldProvenanceEntry>;
}

export type ExtractMode = 'all_categories' | 'single_category';
export type ExtractionEngine = 'gemini_hybrid' | 'html_fallback';

export interface ScrapeJob {
  job_id: string;
  url: string;
  domain: string;
  target_record_type: RecordType;
  extract_mode: ExtractMode;
  max_depth: number;
  max_pages: number;
  pages_crawled: number;
  quarantined_count: number;
  progress_stage: string | null;
  extraction_engine: ExtractionEngine | null;
  source_tier: SourceTier;
  status: 'queued' | 'running' | 'completed' | 'failed' | 'blocked_robots' | 'blocked_registry' | 'deferred_offline';
  retry_count: number;
  max_retries: number;
  http_status: number | null;
  etag: string | null;
  last_modified: string | null;
  robots_allowed: number | null;
  crawl_delay_sec: number | null;
  created_record_id: string | null;
  created_record_ids: string[];
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export type UserRole = 'admin' | 'technician';

export interface UserRoleRecord {
  uid: string | null;
  email: string;
  display_name: string | null;
  role: UserRole;
  updated_by: string | null;
  updated_at: string;
}

export interface OemRegistryEntry {
  domain: string;
  label: string;
  manufacturer_family: string;
  source_tier: SourceTier;
  allowed_path_prefixes: string[];
  requests_per_second: number;
  crawl_delay_sec: number | null;
  enabled: boolean;
  notes: string;
  updated_by: string | null;
  updated_at: string;
}

export type CrawlDocumentType = 'html' | 'pdf' | 'json' | 'csv';

export interface CrawlPageRecord {
  page_id: string;
  job_id: string;
  url: string;
  parent_url: string | null;
  depth: number;
  document_type: CrawlDocumentType;
  status: 'queued' | 'crawled' | 'skipped_robots' | 'blocked_registry' | 'failed' | 'cached_304';
  http_status: number | null;
  title: string | null;
  records_extracted: number;
  quarantined_count: number;
  error_message: string | null;
  crawled_at: string;
}

export type QuarantineReason =
  | 'schema_invalid'
  | 'placeholder_detected'
  | 'unauthorized_domain'
  | 'duplicate_conflict';

export interface QuarantineItem {
  quarantine_id: string;
  job_id: string | null;
  source_url: string | null;
  record_type: string;
  rejection_reason: QuarantineReason;
  errors: string[];
  offending_fields: string[];
  payload: unknown;
  status: 'pending' | 'promoted' | 'purged';
  reviewed_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface CsvFileEntry {
  relativePath: string;
  fileName: string;
  category: string;
  rowCount: number;
  sizeBytes: number;
  updatedAt: string;
}

export interface CsvYearNode {
  year: string;
  files: CsvFileEntry[];
  totalRecords: number;
}

export interface CsvModelNode {
  model: string;
  years: CsvYearNode[];
  totalRecords: number;
}

export interface CsvManufacturerNode {
  manufacturer: string;
  models: CsvModelNode[];
  totalRecords: number;
}

export interface CsvBrandNode {
  brand: string;
  manufacturers: CsvManufacturerNode[];
  totalRecords: number;
}

export interface CsvDatabaseTree {
  rootLabel: string;
  generatedAt: string;
  totalRecords: number;
  totalCsvFiles: number;
  globalIndexFile: CsvFileEntry | null;
  brands: CsvBrandNode[];
}

export interface CsvFilePreview {
  relativePath: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  truncated: boolean;
}

export interface QueueWorkerStatus {
  running: boolean;
  paused: boolean;
  offline_mode: boolean;
  active_job_id: string | null;
  active_url: string | null;
  active_stage: string | null;
  queued_count: number;
  completed_count: number;
}

export interface DomainPolicy {
  domain: string;
  name: string;
  source_tier: SourceTier;
  requests_per_second: number;
  crawl_delay_sec: number | null;
  robots_status: 'unchecked' | 'allowed' | 'disallowed' | 'error';
  last_robots_check: string | null;
  license_note: string;
  enabled: boolean;
}

export interface SpecConflict {
  conflict_id: string;
  existing_record_id: string;
  incoming_record_id: string;
  field_path: string;
  existing_value: string;
  incoming_value: string;
  existing_source: string;
  incoming_source: string;
  status: 'open' | 'kept_existing' | 'accepted_incoming' | 'annotated_both';
  detected_at: string;
}

export interface RagChunk {
  chunk_id: string;
  record_id: string;
  record_type: RecordType;
  vehicle_key: string;
  source_tier: SourceTier;
  verification_status: VerificationStatus;
  chunk_index: number;
  content: string;
  keywords: string[];
  token_estimate: number;
}

export interface DiagnosticQaResponse {
  answer: string;
  mode_used: 'hybrid_gemini' | 'local_deterministic';
  verified_spec_found: boolean;
  notice?: string;
  citations: Array<{
    record_id: string;
    record_type: RecordType;
    title: string;
    vehicle: string;
    source_name: string | null;
    source_tier: SourceTier;
    verification_status: VerificationStatus;
    relevance_score: number;
  }>;
}
