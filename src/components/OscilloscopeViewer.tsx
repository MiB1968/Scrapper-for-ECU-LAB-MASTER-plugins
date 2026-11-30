import React, { useMemo, useState } from 'react';
import type { WaveformProfile } from '../types/automotive';

interface OscilloscopeViewerProps {
  profile: WaveformProfile;
  title: string;
}

interface TraceSpec {
  ch1Label: string;
  ch2Label?: string;
  ch1Min: number;
  ch1Max: number;
  ch2Min?: number;
  ch2Max?: number;
  timeSpanMs: number;
  ch1: number[];
  ch2?: number[];
  faultLabel: string;
}

function generateWaveformSamples(
  signalType: WaveformProfile['signal_type'],
  faultMode: boolean,
  zoom: number
): TraceSpec {
  const N = 360;
  const ch1: number[] = [];
  const ch2: number[] = [];

  if (signalType === 'ckp_cmp_sync' || signalType === 'ckp_inductive') {
    const teethTotal = Math.max(18, Math.round(36 / zoom));
    for (let i = 0; i < N; i++) {
      const t = i / N;
      const toothPos = (t * teethTotal) % 36;
      const inGap = toothPos >= 34.0;
      const amplitude = faultMode ? 3.2 * (0.65 + 0.35 * Math.sin(t * Math.PI * 2)) : 5.2;
      const ckp = inGap ? 0 : Math.sin(toothPos * Math.PI * 2) * amplitude;
      ch1.push(ckp);

      // CMP 3-tooth asymmetric Hall square wave (shifted late by ~2.5 teeth if faultMode)
      const shift = faultMode ? 2.6 : 0;
      const camPos = ((t * teethTotal) - shift + 72) % 36;
      const cmpHigh =
        (camPos >= 3.5 && camPos <= 5.0) ||
        (camPos >= 14.0 && camPos <= 18.5) ||
        (camPos >= 25.0 && camPos <= 29.5);
      ch2.push(cmpHigh ? 4.8 : 0.2);
    }
    return {
      ch1Label: 'Ch1: CKP NE+ (36-2 VR AC)',
      ch2Label: signalType === 'ckp_cmp_sync' ? 'Ch2: Intake CMP G2+ (5V Hall)' : undefined,
      ch1Min: -7,
      ch1Max: 7,
      ch2Min: -1,
      ch2Max: 6.5,
      timeSpanMs: Number((100 / zoom).toFixed(1)),
      ch1,
      ch2: signalType === 'ckp_cmp_sync' ? ch2 : undefined,
      faultLabel: 'Stretched Timing Chain (+2.6 Teeth Phase Shift & Reluctor Runout)',
    };
  }

  if (signalType === 'injector_control') {
    for (let i = 0; i < N; i++) {
      const t = (i / N) * (10 / zoom); // ms
      let v = 14.1;
      if (t >= 2.0 && t < 4.5) {
        v = faultMode ? 0.9 : 0.12;
      } else if (t >= 4.5 && t < 4.68) {
        const peak = faultMode ? 26 : 66;
        v = 14.1 + (peak - 14.1) * ((t - 4.5) / 0.18);
      } else if (t >= 4.68 && t < 6.4) {
        const dt = t - 4.68;
        const peak = faultMode ? 26 : 66;
        const decay = 14.1 + (peak - 14.1) * Math.exp(-dt * 2.8);
        // Pintle closing bump around dt = 0.65 ms (missing if seized/shorted in faultMode)
        const pintleBump = faultMode ? 0 : 6.2 * Math.exp(-Math.pow((dt - 0.65) / 0.16, 2));
        v = decay + pintleBump;
      }
      ch1.push(v);
    }
    return {
      ch1Label: 'Ch1: Injector Control (#10, 10:1 Probe)',
      ch1Min: -5,
      ch1Max: 75,
      timeSpanMs: Number((10 / zoom).toFixed(1)),
      ch1,
      faultLabel: 'Shorted Winding (< 28 V Flyback) & Missing Pintle Hump',
    };
  }

  if (signalType === 'ignition_primary') {
    for (let i = 0; i < N; i++) {
      const t = (i / N) * (10 / zoom); // ms
      let v = 14.1;
      if (t >= 1.5 && t < 4.0) {
        v = 0.25; // dwell
      } else if (t >= 4.0 && t < 4.15) {
        v = faultMode ? 190 : 320; // inductive peak
      } else if (t >= 4.15 && t < (faultMode ? 4.65 : 5.55)) {
        v = faultMode ? 72 : 44 + (t - 4.15) * 4; // spark burn line
      } else if (t >= (faultMode ? 4.65 : 5.55) && t < 7.2) {
        const dt = t - (faultMode ? 4.65 : 5.55);
        // Post-burn damped coil oscillations (missing when internal coil turns shorted)
        v = faultMode ? 14.1 : 14.1 + 16 * Math.exp(-dt * 2.1) * Math.sin(dt * Math.PI * 5.5);
      }
      ch1.push(v);
    }
    return {
      ch1Label: 'Ch1: Ignition Primary (20:1 Attenuator)',
      ch1Min: -20,
      ch1Max: 350,
      timeSpanMs: Number((10 / zoom).toFixed(1)),
      ch1,
      faultLabel: 'Short Burn Time (0.5 ms) & Zero Coil Oscillations (Shorted Turns)',
    };
  }

  if (signalType === 'can_bus') {
    const bits = [0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 0];
    for (let i = 0; i < N; i++) {
      const bitIdx = Math.floor(((i / N) * bits.length) / zoom) % bits.length;
      const dom = bits[bitIdx] === 1;
      if (faultMode) {
        // CAN-H & CAN-L shorted together -> flat 2.5V with noise
        ch1.push(2.52 + Math.sin(i * 0.4) * 0.04);
        ch2.push(2.48 - Math.sin(i * 0.4) * 0.04);
      } else {
        ch1.push(dom ? 3.5 : 2.5);
        ch2.push(dom ? 1.5 : 2.5);
      }
    }
    return {
      ch1Label: 'Ch1: CAN-H (DLC Pin 6)',
      ch2Label: 'Ch2: CAN-L (DLC Pin 14)',
      ch1Min: 0.5,
      ch1Max: 4.5,
      ch2Min: 0.5,
      ch2Max: 4.5,
      timeSpanMs: Number((0.5 / zoom).toFixed(2)),
      ch1,
      ch2,
      faultLabel: 'CAN-H Shorted to CAN-L (Zero Differential — Flat 2.5 V)',
    };
  }

  if (signalType === 'alternator_ripple') {
    for (let i = 0; i < N; i++) {
      const t = (i / N) * (20 / zoom);
      const phase = t * 1.4;
      const baseRipple = Math.abs(Math.sin(phase * Math.PI)) * 0.14 - 0.07;
      const diodeFault =
        faultMode && Math.floor(phase) % 3 === 1
          ? -0.55 * Math.sin((phase % 1) * Math.PI)
          : 0;
      ch1.push(baseRipple + diodeFault);
    }
    return {
      ch1Label: 'Ch1: Battery AC Ripple (AC Coupled)',
      ch1Min: -0.8,
      ch1Max: 0.5,
      timeSpanMs: Number((20 / zoom).toFixed(1)),
      ch1,
      faultLabel: 'Open Rectifier Diode (> 620 mVpp Periodic Dropouts)',
    };
  }

  if (signalType === 'lin_bus') {
    const pattern = [1, 1, 0, 0, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 1, 1];
    for (let i = 0; i < N; i++) {
      const idx = Math.floor(((i / N) * pattern.length) / zoom) % pattern.length;
      const inSlave = idx > 15;
      if (faultMode && inSlave) {
        ch1.push(13.2); // Slave failed to reply
      } else {
        ch1.push(pattern[idx] ? 13.2 : 0.8);
      }
    }
    return {
      ch1Label: 'Ch1: LIN 2.1 Single-Wire Bus (19.2 kbps)',
      ch1Min: -1,
      ch1Max: 15,
      timeSpanMs: Number((20 / zoom).toFixed(1)),
      ch1,
      faultLabel: 'Master Sync Header Present — No Slave Module Response',
    };
  }

  if (signalType === 'pwm_actuator') {
    const duty = faultMode ? 0.86 : 0.44;
    for (let i = 0; i < N; i++) {
      const cyclePos = ((i / N) * (6 / zoom)) % 1;
      ch1.push(cyclePos < duty ? 13.8 : 0.15);
    }
    return {
      ch1Label: 'Ch1: VVT OCV PWM Drive (300 Hz)',
      ch1Min: -1,
      ch1Max: 16,
      timeSpanMs: Number((20 / zoom).toFixed(1)),
      ch1,
      faultLabel: 'Maxed Duty Cycle (86%) — Mechanically Seized OCV Spool',
    };
  }

  if (signalType === 'oxygen_sensor') {
    for (let i = 0; i < N; i++) {
      const t = (i / N) * (10 / zoom);
      if (faultMode) {
        ch1.push(0.45 + 0.14 * Math.sin(t * 1.1));
      } else {
        ch1.push(0.48 + 0.36 * Math.tanh(2.5 * Math.sin(t * 2.4)));
      }
    }
    return {
      ch1Label: 'Ch1: Narrowband Zirconia O2 (B1S1)',
      ch1Min: 0,
      ch1Max: 1.0,
      timeSpanMs: Number((10000 / zoom).toFixed(0)),
      ch1,
      faultLabel: 'Sluggish / Aged Sensor (Compressed 0.31–0.59 V Swing)',
    };
  }

  // Default: MAF & MAP Snap-Throttle Response
  for (let i = 0; i < N; i++) {
    const t = i / N;
    const snap = Math.exp(-Math.pow((t - 0.35) / 0.08, 2));
    const maf = faultMode ? 1.15 + 1.55 * snap : 1.25 + 2.85 * snap;
    const decelDip = Math.exp(-Math.pow((t - 0.56) / 0.09, 2));
    const map = 1.05 + 3.2 * snap - (faultMode ? 0.05 : 0.55) * decelDip;
    ch1.push(maf);
    ch2.push(map);
  }
  return {
    ch1Label: 'Ch1: Hot-Wire MAF (VG)',
    ch2Label: 'Ch2: Intake MAP Signal',
    ch1Min: 0,
    ch1Max: 5.0,
    ch2Min: 0,
    ch2Max: 5.0,
    timeSpanMs: Number((5000 / zoom).toFixed(0)),
    ch1,
    ch2,
    faultLabel: 'Contaminated MAF (< 2.7 V Peak) & Restricted Exhaust Decel',
  };
}

export const OscilloscopeViewer: React.FC<OscilloscopeViewerProps> = ({ profile, title }) => {
  const [faultMode, setFaultMode] = useState(false);
  const [zoom, setZoom] = useState<number>(1);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const trace = useMemo(
    () => generateWaveformSamples(profile.signal_type, faultMode, zoom),
    [profile.signal_type, faultMode, zoom]
  );

  const width = 720;
  const height = 240;
  const padX = 12;
  const padY = 16;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const toPolyline = (samples: number[], minV: number, maxV: number, yOffset = 0, bandH = plotH) =>
    samples
      .map((v, idx) => {
        const x = padX + (idx / (samples.length - 1)) * plotW;
        const norm = (v - minV) / (maxV - minV || 1);
        const y = padY + yOffset + (1 - Math.max(0, Math.min(1, norm))) * bandH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

  const isDualSplit = Boolean(trace.ch2 && profile.signal_type !== 'can_bus' && profile.signal_type !== 'maf_map_signal');
  const ch1Points = toPolyline(
    trace.ch1,
    trace.ch1Min,
    trace.ch1Max,
    0,
    isDualSplit ? plotH * 0.48 : plotH
  );
  const ch2Points = trace.ch2
    ? toPolyline(
        trace.ch2,
        trace.ch2Min ?? trace.ch1Min,
        trace.ch2Max ?? trace.ch1Max,
        isDualSplit ? plotH * 0.54 : 0,
        isDualSplit ? plotH * 0.46 : plotH
      )
    : null;

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const clamped = Math.max(0, Math.min(1, relX));
    setHoverIdx(Math.round(clamped * (trace.ch1.length - 1)));
  };

  const hoverTimeMs =
    hoverIdx !== null ? ((hoverIdx / (trace.ch1.length - 1)) * trace.timeSpanMs).toFixed(2) : null;
  const hoverCh1 = hoverIdx !== null ? trace.ch1[hoverIdx].toFixed(2) : null;
  const hoverCh2 = hoverIdx !== null && trace.ch2 ? trace.ch2[hoverIdx].toFixed(2) : null;

  return (
    <div className="border border-[#1E293B] bg-[#0B0E17] rounded-lg overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#1E293B] bg-[#111827]">
        <div>
          <h4 className="text-sm font-semibold text-slate-100">{title}</h4>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono tabular-nums mt-0.5">
            <span>Scale: {profile.voltage_scale ?? 'Auto'}</span>
            <span aria-hidden="true">·</span>
            <span>Timebase: {profile.time_base ?? 'Auto'}</span>
            <span aria-hidden="true">·</span>
            <span>Coupling: {profile.coupling ?? 'DC'}</span>
            <span aria-hidden="true">·</span>
            <span>Trigger: {profile.trigger_edge ?? 'Rising'}</span>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center bg-[#0B0E17] border border-[#1E293B] rounded-md p-0.5">
            <button
              type="button"
              onClick={() => setFaultMode(false)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                !faultMode ? 'bg-cyan-500/20 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Normal Reference
            </button>
            <button
              type="button"
              onClick={() => setFaultMode(true)}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                faultMode ? 'bg-amber-500/20 text-amber-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Fault Signature
            </button>
          </div>

          <div className="flex items-center bg-[#0B0E17] border border-[#1E293B] rounded-md p-0.5 font-mono text-xs">
            {[0.5, 1, 2].map((z) => (
              <button
                key={z}
                type="button"
                onClick={() => setZoom(z)}
                className={`px-2 py-1 rounded transition-colors ${
                  zoom === z ? 'bg-[#1E293B] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {z}x
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="relative bg-[#070A12] px-2 py-2">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-60 cursor-crosshair select-none"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
          role="img"
          aria-label={`Oscilloscope trace for ${title}`}
        >
          {/* Calibrated 10x8 Graticule Grid */}
          {Array.from({ length: 11 }).map((_, idx) => {
            const x = padX + (idx / 10) * plotW;
            return (
              <line
                key={`v-${idx}`}
                x1={x}
                y1={padY}
                x2={x}
                y2={height - padY}
                stroke={idx === 5 ? '#1E293B' : '#131C2E'}
                strokeWidth={idx === 5 ? 1.2 : 0.8}
              />
            );
          })}
          {Array.from({ length: 9 }).map((_, idx) => {
            const y = padY + (idx / 8) * plotH;
            return (
              <line
                key={`h-${idx}`}
                x1={padX}
                y1={y}
                x2={width - padX}
                y2={y}
                stroke={idx === 4 ? '#1E293B' : '#131C2E'}
                strokeWidth={idx === 4 ? 1.2 : 0.8}
              />
            );
          })}

          {/* Channel 1 Phosphor Cyan Trace */}
          <polyline
            fill="none"
            stroke="#06B6D4"
            strokeWidth="2"
            strokeLinejoin="round"
            points={ch1Points}
          />

          {/* Channel 2 Calibrated Amber Trace */}
          {ch2Points && (
            <polyline
              fill="none"
              stroke="#F59E0B"
              strokeWidth="1.9"
              strokeLinejoin="round"
              points={ch2Points}
            />
          )}

          {/* Crosshair cursor */}
          {hoverIdx !== null && (
            <line
              x1={padX + (hoverIdx / (trace.ch1.length - 1)) * plotW}
              y1={padY}
              x2={padX + (hoverIdx / (trace.ch1.length - 1)) * plotW}
              y2={height - padY}
              stroke="#94A3B8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
          )}
        </svg>

        {/* Precision HUD Readout Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-[#1E293B] text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-cyan-400">■ {trace.ch1Label}</span>
            {trace.ch2Label && <span className="text-amber-400">■ {trace.ch2Label}</span>}
          </div>

          <div className="text-slate-300">
            {hoverIdx !== null ? (
              <span>
                T = {hoverTimeMs} ms · Ch1 = {hoverCh1} V{hoverCh2 !== null ? ` · Ch2 = ${hoverCh2} V` : ''}
              </span>
            ) : faultMode ? (
              <span className="text-amber-300">Fault Mode: {trace.faultLabel}</span>
            ) : (
              <span className="text-slate-400">Hover trace to probe exact time & voltage</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
