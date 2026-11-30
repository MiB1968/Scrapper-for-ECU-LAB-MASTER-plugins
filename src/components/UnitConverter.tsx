import { ArrowLeftRight, Calculator, ChevronDown, ChevronUp } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import type { NormalizedUnitEntry } from '../types/automotive';
import {
  extractAllMeasurementsFromText,
  formatNormalizedBadgeText,
  type UnitDisplaySystem,
} from '../utils/unitNormalizer';

interface UnitConverterProps {
  unitSystem: UnitDisplaySystem;
  onUnitSystemChange: (system: UnitDisplaySystem) => void;
  normalizedUnits?: Record<string, NormalizedUnitEntry> | null;
}

type ConverterCategory = 'pressure' | 'temperature' | 'resistance' | 'voltage' | 'frequency' | 'time';

interface UnitDef {
  id: string;
  label: string;
  toBase: (v: number) => number;
  fromBase: (v: number) => number;
}

const CONVERTER_DEFS: Record<ConverterCategory, { label: string; defaultVal: string; units: UnitDef[] }> = {
  pressure: {
    label: 'Pressure',
    defaultVal: '101.3',
    units: [
      { id: 'kPa', label: 'kPa', toBase: (v) => v, fromBase: (v) => v },
      { id: 'psi', label: 'PSI', toBase: (v) => v * 6.89476, fromBase: (v) => v * 0.145038 },
      { id: 'bar', label: 'bar', toBase: (v) => v * 100, fromBase: (v) => v / 100 },
      { id: 'MPa', label: 'MPa', toBase: (v) => v * 1000, fromBase: (v) => v / 1000 },
      { id: 'inHg', label: 'inHg', toBase: (v) => v * 3.38639, fromBase: (v) => v / 3.38639 },
    ],
  },
  temperature: {
    label: 'Temperature',
    defaultVal: '85',
    units: [
      { id: 'C', label: '°C', toBase: (v) => v, fromBase: (v) => v },
      { id: 'F', label: '°F', toBase: (v) => ((v - 32) * 5) / 9, fromBase: (v) => (v * 9) / 5 + 32 },
    ],
  },
  resistance: {
    label: 'Resistance',
    defaultVal: '2.45',
    units: [
      { id: 'kOhm', label: 'kΩ', toBase: (v) => v * 1000, fromBase: (v) => v / 1000 },
      { id: 'Ohm', label: 'Ω', toBase: (v) => v, fromBase: (v) => v },
      { id: 'MOhm', label: 'MΩ', toBase: (v) => v * 1_000_000, fromBase: (v) => v / 1_000_000 },
    ],
  },
  voltage: {
    label: 'Voltage',
    defaultVal: '5.0',
    units: [
      { id: 'V', label: 'V', toBase: (v) => v, fromBase: (v) => v },
      { id: 'mV', label: 'mV', toBase: (v) => v / 1000, fromBase: (v) => v * 1000 },
    ],
  },
  frequency: {
    label: 'Frequency',
    defaultVal: '300',
    units: [
      { id: 'Hz', label: 'Hz', toBase: (v) => v, fromBase: (v) => v },
      { id: 'kHz', label: 'kHz', toBase: (v) => v * 1000, fromBase: (v) => v / 1000 },
    ],
  },
  time: {
    label: 'Pulse Width',
    defaultVal: '2.5',
    units: [
      { id: 'ms', label: 'ms', toBase: (v) => v, fromBase: (v) => v },
      { id: 'us', label: 'µs', toBase: (v) => v / 1000, fromBase: (v) => v * 1000 },
    ],
  },
};

function formatConvertedNumber(n: number): string {
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  if (abs >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  if (abs >= 10) return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 3 });
}

/**
 * Inline display helper that renders an automotive technical string together with
 * its automatic converted equivalent(s) according to the active UnitDisplaySystem.
 */
export const ConvertedValueDisplay: React.FC<{
  rawValue: string | null | undefined;
  unitSystem: UnitDisplaySystem;
  compact?: boolean;
}> = ({ rawValue, unitSystem, compact = false }) => {
  const conversions = useMemo(
    () => (rawValue ? extractAllMeasurementsFromText(rawValue) : []),
    [rawValue]
  );

  if (!rawValue) {
    return <span className="font-mono text-slate-600 italic">null (not documented)</span>;
  }

  if (compact) {
    return (
      <span className="font-mono tabular-nums text-cyan-300">
        {conversions.length > 0
          ? conversions.map((entry) => formatNormalizedBadgeText(entry, unitSystem)).join(' | ')
          : '—'}
      </span>
    );
  }

  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-mono tabular-nums text-slate-100">{rawValue}</span>
      {conversions.length > 0 && (
        <span className="font-mono tabular-nums text-[11px] text-cyan-400/90">
          Converted ({unitSystem.toUpperCase()}):{' '}
          {conversions.map((entry) => formatNormalizedBadgeText(entry, unitSystem)).join(' | ')}
        </span>
      )}
    </div>
  );
};

/**
 * UnitConverter utility component for Knowledge Explorer:
 * 1. Controls global Dual / SI / Imperial conversion display across all specs and measurements.
 * 2. Provides a collapsible bench-top automotive unit calculator (kPa <-> PSI/bar/inHg, °C <-> °F, Ω <-> kΩ, V <-> mV, Hz <-> kHz, ms <-> µs).
 * 3. Displays the record's ingestion-normalized SI + Imperial unit audit table preserving original source values.
 */
export const UnitConverter: React.FC<UnitConverterProps> = ({
  unitSystem,
  onUnitSystemChange,
  normalizedUnits,
}) => {
  const [calcOpen, setCalcOpen] = useState(false);
  const [category, setCategory] = useState<ConverterCategory>('pressure');
  const [inputValue, setInputValue] = useState<string>('101.3');
  const [fromUnitId, setFromUnitId] = useState<string>('kPa');
  const [toUnitId, setToUnitId] = useState<string>('psi');

  const activeCategoryDef = CONVERTER_DEFS[category];

  const handleCategoryChange = (nextCat: ConverterCategory) => {
    const def = CONVERTER_DEFS[nextCat];
    setCategory(nextCat);
    setInputValue(def.defaultVal);
    setFromUnitId(def.units[0].id);
    setToUnitId(def.units[1]?.id ?? def.units[0].id);
  };

  const handleSwapUnits = () => {
    setFromUnitId(toUnitId);
    setToUnitId(fromUnitId);
  };

  const convertedOutput = useMemo(() => {
    const num = parseFloat(inputValue);
    if (Number.isNaN(num)) return null;
    const fromDef = activeCategoryDef.units.find((u) => u.id === fromUnitId) ?? activeCategoryDef.units[0];
    const toDef = activeCategoryDef.units.find((u) => u.id === toUnitId) ?? activeCategoryDef.units[1] ?? activeCategoryDef.units[0];
    const base = fromDef.toBase(num);
    return {
      value: formatConvertedNumber(toDef.fromBase(base)),
      unitLabel: toDef.label,
      fromLabel: fromDef.label,
    };
  }, [activeCategoryDef, inputValue, fromUnitId, toUnitId]);

  const normalizedEntries = useMemo(
    () => (normalizedUnits ? Object.entries(normalizedUnits) : []),
    [normalizedUnits]
  );

  return (
    <div className="space-y-2.5">
      {/* Display Mode Switcher & Bench Calculator Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-300">Unit Display:</span>
          <div className="flex items-center bg-[#0B0E17] border border-[#1E293B] rounded-md p-0.5 text-[11px] font-mono">
            {(
              [
                ['dual', 'Dual SI + Imp'],
                ['si', 'SI Metric'],
                ['imperial', 'Imperial'],
              ] as Array<[UnitDisplaySystem, string]>
            ).map(([sys, label]) => (
              <button
                key={sys}
                type="button"
                onClick={() => onUnitSystemChange(sys)}
                className={`px-2 py-1 rounded transition-colors whitespace-nowrap ${
                  unitSystem === sys
                    ? 'bg-cyan-500/20 text-cyan-300'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setCalcOpen((v) => !v)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded-md hover:border-cyan-500/50 transition-colors whitespace-nowrap"
        >
          <Calculator className="w-3.5 h-3.5 text-cyan-400" />
          Bench Unit Converter
          {calcOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Collapsible Interactive Automotive Unit Converter Bench Tool */}
      {calcOpen && (
        <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md p-3.5 space-y-3">
          <div className="flex flex-wrap items-center gap-1">
            {(Object.keys(CONVERTER_DEFS) as ConverterCategory[]).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => handleCategoryChange(cat)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                  category === cat
                    ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                    : 'bg-[#111827] text-slate-400 border-[#1E293B] hover:text-slate-200'
                }`}
              >
                {CONVERTER_DEFS[cat].label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center text-xs">
            <div className="sm:col-span-3">
              <label htmlFor="unit-conv-input" className="sr-only">
                Measurement value
              </label>
              <input
                id="unit-conv-input"
                type="number"
                step="any"
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono tabular-nums bg-[#111827] border border-[#1E293B] rounded text-slate-100 focus:outline-none focus:border-cyan-500"
              />
            </div>

            <div className="sm:col-span-3">
              <select
                aria-label="From unit"
                value={fromUnitId}
                onChange={(e) => setFromUnitId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                {activeCategoryDef.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-1 flex justify-center">
              <button
                type="button"
                onClick={handleSwapUnits}
                aria-label="Swap conversion units"
                className="p-1.5 text-slate-400 hover:text-cyan-300 bg-[#111827] border border-[#1E293B] rounded"
              >
                <ArrowLeftRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="sm:col-span-2">
              <select
                aria-label="To unit"
                value={toUnitId}
                onChange={(e) => setToUnitId(e.target.value)}
                className="w-full px-2.5 py-1.5 font-mono bg-[#111827] border border-[#1E293B] rounded text-slate-200 focus:outline-none focus:border-cyan-500"
              >
                {activeCategoryDef.units.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-3 px-3 py-1.5 bg-[#111827] border border-cyan-500/30 rounded font-mono tabular-nums text-cyan-300 text-right">
              {convertedOutput ? `${convertedOutput.value} ${convertedOutput.unitLabel}` : '—'}
            </div>
          </div>
        </div>
      )}

      {/* Record Normalized Units Summary Table (Original Source Preserved) */}
      {normalizedEntries.length > 0 && (
        <div className="border border-[#1E293B] bg-[#0B0E17] rounded-md overflow-hidden">
          <div className="px-3.5 py-2 border-b border-[#1E293B] flex items-center justify-between text-[11px] font-mono">
            <span className="text-cyan-400">
              Auto-Converted Record Units (Original Source Values Preserved)
            </span>
            <span className="text-slate-500 tabular-nums">{normalizedEntries.length} fields</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px] font-mono tabular-nums">
              <thead className="text-slate-500 border-b border-[#1E293B]">
                <tr>
                  <th className="py-1.5 px-3 font-medium">Field</th>
                  <th className="py-1.5 px-3 font-medium">Original Source</th>
                  <th className="py-1.5 px-3 font-medium">Converted ({unitSystem.toUpperCase()})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E293B]/70">
                {normalizedEntries.map(([key, entry]) => (
                  <tr key={key}>
                    <td className="py-1.5 px-3 text-slate-400 whitespace-nowrap">
                      {key.replace(/_/g, ' ')}
                    </td>
                    <td className="py-1.5 px-3 text-slate-300">{entry.original}</td>
                    <td className="py-1.5 px-3 text-cyan-300 whitespace-nowrap">
                      {formatNormalizedBadgeText(entry, unitSystem)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
