import * as d3 from 'd3';
import { Eye, EyeOff, Grid, Info, Move, RotateCcw, Trash2, Upload } from 'lucide-react';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { WaveformProfile } from '../types/automotive';

interface D3OscilloscopeOverlayProps {
  profile: WaveformProfile;
  title: string;
  recordId?: string;
  vehicleLabel?: string;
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

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_CAPTURE_BYTES = 12 * 1024 * 1024; // 12 MB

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

      const shift = faultMode ? 2.6 : 0;
      const camPos = (t * teethTotal - shift + 72) % 36;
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
      const t = (i / N) * (10 / zoom);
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
      const t = (i / N) * (10 / zoom);
      let v = 14.1;
      if (t >= 1.5 && t < 4.0) {
        v = 0.25;
      } else if (t >= 4.0 && t < 4.15) {
        v = faultMode ? 190 : 320;
      } else if (t >= 4.15 && t < (faultMode ? 4.65 : 5.55)) {
        v = faultMode ? 72 : 44 + (t - 4.15) * 4;
      } else if (t >= (faultMode ? 4.65 : 5.55) && t < 7.2) {
        const dt = t - (faultMode ? 4.65 : 5.55);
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
        ch1.push(13.2);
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

export const D3OscilloscopeOverlay: React.FC<D3OscilloscopeOverlayProps> = ({
  profile,
  title,
  recordId,
  vehicleLabel,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [faultMode, setFaultMode] = useState(false);
  const [zoom, setZoom] = useState<number>(1);
  const [captureUrl, setCaptureUrl] = useState<string | null>(null);
  const [captureName, setCaptureName] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  // Overlay calibration controls
  const [captureOpacity, setCaptureOpacity] = useState<number>(0.75);
  const [traceOpacity, setTraceOpacity] = useState<number>(0.95);
  const [offsetX, setOffsetX] = useState<number>(0);
  const [offsetY, setOffsetY] = useState<number>(0);
  const [scaleX, setScaleX] = useState<number>(1);
  const [scaleY, setScaleY] = useState<number>(1);
  const [showGraticule, setShowGraticule] = useState<boolean>(true);
  const [showReferenceTrace, setShowReferenceTrace] = useState<boolean>(true);
  const [showMetadataHud, setShowMetadataHud] = useState<boolean>(true);
  const [dragAlignMode, setDragAlignMode] = useState<boolean>(false);

  const [probeReadout, setProbeReadout] = useState<{
    timeMs: string;
    ch1: string;
    ch2: string | null;
  } | null>(null);

  const trace = useMemo(
    () => generateWaveformSamples(profile.signal_type, faultMode, zoom),
    [profile.signal_type, faultMode, zoom]
  );

  // Cleanup object URL on change or unmount
  useEffect(() => {
    return () => {
      if (captureUrl) {
        URL.revokeObjectURL(captureUrl);
      }
    };
  }, [captureUrl]);

  const handleCaptureFile = (file: File | null | undefined) => {
    setUploadError(null);
    if (!file) return;
    if (!ALLOWED_IMAGE_MIMES.has(file.type)) {
      setUploadError('Unsupported image format. Upload a PNG, JPEG, or WebP oscilloscope screenshot.');
      return;
    }
    if (file.size > MAX_CAPTURE_BYTES) {
      setUploadError('Capture image exceeds 12 MB limit.');
      return;
    }
    const nextUrl = URL.createObjectURL(file);
    setCaptureUrl(nextUrl);
    setCaptureName(file.name);
    setOffsetX(0);
    setOffsetY(0);
    setScaleX(1);
    setScaleY(1);
    setCaptureOpacity(0.78);
    setTraceOpacity(0.95);
    setDragAlignMode(true);
  };

  const handleClearCapture = () => {
    setCaptureUrl(null);
    setCaptureName(null);
    setUploadError(null);
    setOffsetX(0);
    setOffsetY(0);
    setScaleX(1);
    setScaleY(1);
    setDragAlignMode(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleResetAlignment = () => {
    setOffsetX(0);
    setOffsetY(0);
    setScaleX(1);
    setScaleY(1);
    setCaptureOpacity(0.78);
    setTraceOpacity(0.95);
  };

  // D3.js calibrated oscilloscope renderer & interactive overlay engine
  useEffect(() => {
    const svgEl = svgRef.current;
    if (!svgEl) return;

    const width = 760;
    const height = 296;
    const margin = { top: 16, right: 16, bottom: 28, left: 46 };
    const plotW = width - margin.left - margin.right;
    const plotH = height - margin.top - margin.bottom;

    const svg = d3.select(svgEl);
    svg.selectAll('*').remove();

    const defs = svg.append('defs');
    defs
      .append('clipPath')
      .attr('id', 'osc-plot-clip')
      .append('rect')
      .attr('x', 0)
      .attr('y', 0)
      .attr('width', plotW)
      .attr('height', plotH);

    // Plot root group
    const root = svg
      .append('g')
      .attr('transform', `translate(${margin.left},${margin.top})`);

    // Subtle dark canvas backing
    root
      .append('rect')
      .attr('x', 0)
      .attr('y', 0)
      .attr('width', plotW)
      .attr('height', plotH)
      .attr('fill', '#070A12');

    // Layer 1: Uploaded oscilloscope capture screenshot inside exact plot area
    if (captureUrl) {
      root
        .append('image')
        .attr('href', captureUrl)
        .attr('x', 0)
        .attr('y', 0)
        .attr('width', plotW)
        .attr('height', plotH)
        .attr('preserveAspectRatio', 'xMidYMid meet')
        .attr('opacity', captureOpacity)
        .attr('clip-path', 'url(#osc-plot-clip)');
    }

    // D3 Linear Scales for time (X) and Channel 1 / Channel 2 voltage (Y)
    const xScale = d3.scaleLinear().domain([0, trace.timeSpanMs]).range([0, plotW]);
    const isDualSplit = Boolean(
      trace.ch2 && profile.signal_type !== 'can_bus' && profile.signal_type !== 'maf_map_signal'
    );

    const yScaleCh1 = d3
      .scaleLinear()
      .domain([trace.ch1Min, trace.ch1Max])
      .range([isDualSplit ? plotH * 0.48 : plotH, 0]);

    const yScaleCh2 = trace.ch2
      ? d3
          .scaleLinear()
          .domain([trace.ch2Min ?? trace.ch1Min, trace.ch2Max ?? trace.ch1Max])
          .range([plotH, isDualSplit ? plotH * 0.54 : 0])
      : null;

    // Layer 2: Calibrated 10x8 Graticule Grid via D3 ticks
    if (showGraticule) {
      const gridG = root.append('g').attr('class', 'osc-grid');
      const vTicks = d3.range(0, 11).map((i) => (i / 10) * plotW);
      const hTicks = d3.range(0, 9).map((i) => (i / 8) * plotH);

      gridG
        .selectAll('line.v-grid')
        .data(vTicks)
        .join('line')
        .attr('x1', (d) => d)
        .attr('y1', 0)
        .attr('x2', (d) => d)
        .attr('y2', plotH)
        .attr('stroke', (_, idx) => (idx === 5 ? '#334155' : '#1E293B'))
        .attr('stroke-opacity', captureUrl ? 0.45 : 0.85)
        .attr('stroke-width', (_, idx) => (idx === 5 ? 1.1 : 0.75));

      gridG
        .selectAll('line.h-grid')
        .data(hTicks)
        .join('line')
        .attr('x1', 0)
        .attr('y1', (d) => d)
        .attr('x2', plotW)
        .attr('y2', (d) => d)
        .attr('stroke', (_, idx) => (idx === 4 ? '#334155' : '#1E293B'))
        .attr('stroke-opacity', captureUrl ? 0.45 : 0.85)
        .attr('stroke-width', (_, idx) => (idx === 4 ? 1.1 : 0.75));
    }

    // D3 Axes (Time ms along bottom, Voltage V along left)
    const xAxis = d3
      .axisBottom(xScale)
      .ticks(5)
      .tickFormat((d) => `${d}ms`);
    const yAxis = d3
      .axisLeft(yScaleCh1)
      .ticks(isDualSplit ? 4 : 6)
      .tickFormat((d) => `${d}V`);

    const xAxisG = root
      .append('g')
      .attr('transform', `translate(0,${plotH})`)
      .call(xAxis);
    xAxisG.selectAll('path, line').attr('stroke', '#334155');
    xAxisG
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .style('font-family', 'JetBrains Mono, monospace')
      .style('font-size', '10px');

    const yAxisG = root.append('g').call(yAxis);
    yAxisG.selectAll('path, line').attr('stroke', '#334155');
    yAxisG
      .selectAll('text')
      .attr('fill', '#94A3B8')
      .style('font-family', 'JetBrains Mono, monospace')
      .style('font-size', '10px');

    // Layer 3: Calibrated Reference Waveforms (with X/Y Offset + X/Y Scale transform around center)
    const traceViewport = root.append('g').attr('clip-path', 'url(#osc-plot-clip)');
    const cx = plotW / 2;
    const cy = plotH / 2;

    const traceTransform = `translate(${cx + offsetX}, ${cy + offsetY}) scale(${scaleX}, ${scaleY}) translate(${-cx}, ${-cy})`;

    const traceG = traceViewport
      .append('g')
      .attr('transform', traceTransform)
      .attr('opacity', showReferenceTrace ? traceOpacity : 0);

    const ch1Data = trace.ch1.map((v, idx) => ({
      t: (idx / (trace.ch1.length - 1)) * trace.timeSpanMs,
      v,
    }));

    const lineCh1 = d3
      .line<{ t: number; v: number }>()
      .x((d) => xScale(d.t))
      .y((d) => yScaleCh1(d.v));

    // Crisp phosphor glow backing when overlaying on a bright/noisy capture
    if (captureUrl) {
      traceG
        .append('path')
        .datum(ch1Data)
        .attr('fill', 'none')
        .attr('stroke', '#020617')
        .attr('stroke-width', 4.4 / Math.max(scaleX, scaleY, 0.75))
        .attr('stroke-opacity', 0.72)
        .attr('stroke-linejoin', 'round')
        .attr('d', lineCh1);
    }

    traceG
      .append('path')
      .datum(ch1Data)
      .attr('fill', 'none')
      .attr('stroke', '#06B6D4')
      .attr('stroke-width', 2.1 / Math.max(scaleX, scaleY, 0.75))
      .attr('stroke-linejoin', 'round')
      .attr('d', lineCh1);

    if (trace.ch2 && yScaleCh2) {
      const ch2Data = trace.ch2.map((v, idx) => ({
        t: (idx / (trace.ch2!.length - 1)) * trace.timeSpanMs,
        v,
      }));
      const lineCh2 = d3
        .line<{ t: number; v: number }>()
        .x((d) => xScale(d.t))
        .y((d) => yScaleCh2(d.v));

      if (captureUrl) {
        traceG
          .append('path')
          .datum(ch2Data)
          .attr('fill', 'none')
          .attr('stroke', '#020617')
          .attr('stroke-width', 4.2 / Math.max(scaleX, scaleY, 0.75))
          .attr('stroke-opacity', 0.72)
          .attr('stroke-linejoin', 'round')
          .attr('d', lineCh2);
      }

      traceG
        .append('path')
        .datum(ch2Data)
        .attr('fill', 'none')
        .attr('stroke', '#F59E0B')
        .attr('stroke-width', 2.0 / Math.max(scaleX, scaleY, 0.75))
        .attr('stroke-linejoin', 'round')
        .attr('d', lineCh2);
    }

    // Layer 3b: D3 On-Canvas Reference Waveform Metadata HUD (from JSON record)
    if (showMetadataHud) {
      const metaLines = [
        recordId ? `REF: ${recordId}${vehicleLabel ? ` · ${vehicleLabel}` : ''}` : `REF: ${profile.signal_type}`,
        `Scale: ${profile.voltage_scale ?? 'Auto'} · Timebase: ${profile.time_base ?? 'Auto'} · ${profile.coupling ?? 'DC'} / ${profile.trigger_edge ?? 'Rising'}`,
        [
          profile.expected_amplitude ? `Amp: ${profile.expected_amplitude}` : null,
          profile.frequency ? `Freq: ${profile.frequency}` : null,
          profile.duty_cycle ? `Duty: ${profile.duty_cycle}` : null,
        ]
          .filter(Boolean)
          .join(' · ') || `Mode: ${faultMode ? 'Fault Signature' : 'Normal Reference'}`,
      ];

      const hudG = root.append('g').attr('pointer-events', 'none').attr('transform', 'translate(10, 8)');
      hudG
        .append('rect')
        .attr('width', 420)
        .attr('height', 46)
        .attr('rx', 4)
        .attr('fill', '#0B0E17')
        .attr('fill-opacity', captureUrl ? 0.84 : 0.72)
        .attr('stroke', '#1E293B')
        .attr('stroke-width', 1);

      metaLines.forEach((lineText, idx) => {
        hudG
          .append('text')
          .attr('x', 8)
          .attr('y', 13 + idx * 13)
          .attr('fill', idx === 0 ? '#22D3EE' : '#CBD5E1')
          .style('font-family', 'JetBrains Mono, monospace')
          .style('font-size', '9.5px')
          .text(lineText.slice(0, 72));
      });
    }

    // Layer 4: Interactive Crosshair Cursor + D3 Drag-to-Align Overlay
    const crosshairLine = root
      .append('line')
      .attr('y1', 0)
      .attr('y2', plotH)
      .attr('stroke', '#94A3B8')
      .attr('stroke-width', 1)
      .attr('stroke-dasharray', '3 3')
      .style('opacity', 0);

    const probeDotCh1 = root
      .append('circle')
      .attr('r', 3.5)
      .attr('fill', '#06B6D4')
      .attr('stroke', '#070A12')
      .attr('stroke-width', 1.5)
      .style('opacity', 0);

    const interactionRect = root
      .append('rect')
      .attr('x', 0)
      .attr('y', 0)
      .attr('width', plotW)
      .attr('height', plotH)
      .attr('fill', 'transparent')
      .style('cursor', dragAlignMode ? 'grab' : 'crosshair');

    if (dragAlignMode) {
      const dragBehavior = d3
        .drag<SVGRectElement, unknown>()
        .on('start', () => {
          interactionRect.style('cursor', 'grabbing');
        })
        .on('drag', (event) => {
          setOffsetX((prev) => Math.max(-240, Math.min(240, Math.round(prev + event.dx))));
          setOffsetY((prev) => Math.max(-130, Math.min(130, Math.round(prev + event.dy))));
        })
        .on('end', () => {
          interactionRect.style('cursor', 'grab');
        });
      interactionRect.call(dragBehavior);
    } else {
      interactionRect
        .on('mousemove', (event) => {
          const [mx] = d3.pointer(event);
          const clampedX = Math.max(0, Math.min(plotW, mx));
          const ratio = clampedX / plotW;
          const idx = Math.round(ratio * (trace.ch1.length - 1));
          const tMs = (idx / (trace.ch1.length - 1)) * trace.timeSpanMs;

          crosshairLine.attr('x1', clampedX).attr('x2', clampedX).style('opacity', 1);
          probeDotCh1
            .attr('cx', clampedX)
            .attr('cy', yScaleCh1(trace.ch1[idx]))
            .style('opacity', showReferenceTrace ? 1 : 0);

          setProbeReadout({
            timeMs: tMs.toFixed(2),
            ch1: trace.ch1[idx].toFixed(2),
            ch2: trace.ch2 ? trace.ch2[idx].toFixed(2) : null,
          });
        })
        .on('mouseleave', () => {
          crosshairLine.style('opacity', 0);
          probeDotCh1.style('opacity', 0);
          setProbeReadout(null);
        });
    }
  }, [
    trace,
    profile.signal_type,
    captureUrl,
    captureOpacity,
    traceOpacity,
    offsetX,
    offsetY,
    scaleX,
    scaleY,
    showGraticule,
    showReferenceTrace,
    showMetadataHud,
    dragAlignMode,
    recordId,
    vehicleLabel,
    faultMode,
    profile.voltage_scale,
    profile.time_base,
    profile.coupling,
    profile.trigger_edge,
    profile.expected_amplitude,
    profile.frequency,
    profile.duty_cycle,
  ]);

  return (
    <div className="border border-[#1E293B] bg-[#0B0E17] rounded-lg overflow-hidden">
      {/* Scope Header & Primary Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-[#1E293B] bg-[#111827]">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold text-slate-100 truncate">{title}</h4>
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

        <div className="flex flex-wrap items-center gap-2">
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
                className={`px-2 py-1 rounded transition-colors whitespace-nowrap ${
                  zoom === z ? 'bg-[#1E293B] text-cyan-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {z}x
              </button>
            ))}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => handleCaptureFile(e.target.files?.[0])}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-cyan-300 bg-cyan-500/10 border border-cyan-500/40 rounded-md hover:bg-cyan-500/20 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            {captureUrl ? 'Replace Capture' : 'Upload Scope Capture'}
          </button>
        </div>
      </div>

      {/* Screenshot Overlay Calibration Strip (Active when a capture is loaded) */}
      {captureUrl && (
        <div className="px-4 py-2.5 border-b border-[#1E293B] bg-[#0F1624] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 font-mono text-slate-300">
              <span className="text-cyan-400">OVERLAY ACTIVE</span>
              <span className="text-slate-600">·</span>
              <span className="truncate max-w-[220px]" title={captureName ?? undefined}>
                {captureName}
              </span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-400 tabular-nums">
                Offset ({offsetX}px, {offsetY}px) · Scale ({scaleX.toFixed(2)}x, {scaleY.toFixed(2)}x)
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setDragAlignMode((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded border transition-colors whitespace-nowrap ${
                  dragAlignMode
                    ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                    : 'bg-[#0B0E17] text-slate-400 border-[#1E293B] hover:text-slate-200'
                }`}
              >
                <Move className="w-3 h-3" /> {dragAlignMode ? 'Drag-Align On' : 'Probe Crosshair'}
              </button>
              <button
                type="button"
                onClick={() => setShowReferenceTrace((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded hover:border-slate-600 whitespace-nowrap"
              >
                {showReferenceTrace ? <Eye className="w-3 h-3 text-cyan-400" /> : <EyeOff className="w-3 h-3" />}
                Trace
              </button>
              <button
                type="button"
                onClick={() => setShowGraticule((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded hover:border-slate-600 whitespace-nowrap"
              >
                <Grid className="w-3 h-3 text-slate-400" /> Grid
              </button>
              <button
                type="button"
                onClick={() => setShowMetadataHud((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded border transition-colors whitespace-nowrap ${
                  showMetadataHud
                    ? 'bg-cyan-500/15 text-cyan-300 border-cyan-500/40'
                    : 'bg-[#0B0E17] text-slate-400 border-[#1E293B] hover:text-slate-200'
                }`}
              >
                <Info className="w-3 h-3" /> Metadata HUD
              </button>
              <button
                type="button"
                onClick={handleResetAlignment}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-300 bg-[#0B0E17] border border-[#1E293B] rounded hover:border-slate-600 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" /> Reset
              </button>
              <button
                type="button"
                onClick={handleClearCapture}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-rose-300 bg-[#0B0E17] border border-rose-900/60 rounded hover:bg-rose-950/40 whitespace-nowrap"
              >
                <Trash2 className="w-3 h-3" /> Clear
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-[11px] font-mono tabular-nums text-slate-400">
            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Capture Opacity</span>
                <span className="text-slate-200">{Math.round(captureOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.1}
                max={1}
                step={0.05}
                value={captureOpacity}
                onChange={(e) => setCaptureOpacity(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Trace Opacity</span>
                <span className="text-slate-200">{Math.round(traceOpacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={1}
                step={0.05}
                value={traceOpacity}
                onChange={(e) => setTraceOpacity(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>X Scale (Time)</span>
                <span className="text-slate-200">{scaleX.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={scaleX}
                onChange={(e) => setScaleX(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Y Scale (Volt)</span>
                <span className="text-slate-200">{scaleY.toFixed(2)}x</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={2}
                step={0.05}
                value={scaleY}
                onChange={(e) => setScaleY(parseFloat(e.target.value))}
                className="w-full accent-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>X Offset</span>
                <span className="text-slate-200">{offsetX}px</span>
              </div>
              <input
                type="range"
                min={-240}
                max={240}
                step={2}
                value={offsetX}
                onChange={(e) => setOffsetX(parseInt(e.target.value, 10))}
                className="w-full accent-cyan-400"
              />
            </label>

            <label className="space-y-1">
              <div className="flex justify-between">
                <span>Y Offset</span>
                <span className="text-slate-200">{offsetY}px</span>
              </div>
              <input
                type="range"
                min={-130}
                max={130}
                step={2}
                value={offsetY}
                onChange={(e) => setOffsetY(parseInt(e.target.value, 10))}
                className="w-full accent-cyan-400"
              />
            </label>
          </div>
        </div>
      )}

      {uploadError && (
        <div className="px-4 py-2 text-xs bg-rose-950/40 border-b border-rose-800/60 text-rose-200">
          {uploadError}
        </div>
      )}

      {/* D3.js Interactive Viewport (also accepts Drag & Drop scope capture images) */}
      <div
        className={`relative bg-[#070A12] px-2 pt-2 transition-colors ${
          isDraggingFile ? 'ring-2 ring-inset ring-cyan-400 bg-cyan-950/20' : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFile(true);
        }}
        onDragLeave={() => setIsDraggingFile(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingFile(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) handleCaptureFile(dropped);
        }}
      >
        <svg
          ref={svgRef}
          viewBox="0 0 760 296"
          className="w-full h-72 select-none"
          role="img"
          aria-label={`D3 oscilloscope reference overlay for ${title}`}
        />

        {isDraggingFile && (
          <div className="absolute inset-0 flex items-center justify-center bg-[#070A12]/80 pointer-events-none">
            <div className="px-4 py-2.5 border border-cyan-400/60 bg-[#111827] rounded-md text-xs font-medium text-cyan-300">
              Drop PNG, JPEG, or WebP oscilloscope capture to overlay reference trace
            </div>
          </div>
        )}

        {/* Precision HUD Readout Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-t border-[#1E293B] text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-cyan-400">■ {trace.ch1Label}</span>
            {trace.ch2Label && <span className="text-amber-400">■ {trace.ch2Label}</span>}
          </div>

          <div className="text-slate-300">
            {probeReadout ? (
              <span>
                T = {probeReadout.timeMs} ms · Ch1 = {probeReadout.ch1} V
                {probeReadout.ch2 !== null ? ` · Ch2 = ${probeReadout.ch2} V` : ''}
              </span>
            ) : dragAlignMode && captureUrl ? (
              <span className="text-cyan-300">
                Drag directly on trace to align with capture · Switch to Probe Crosshair for cursor readout
              </span>
            ) : faultMode ? (
              <span className="text-amber-300">Fault Mode: {trace.faultLabel}</span>
            ) : (
              <span className="text-slate-400">
                Hover trace to probe time/voltage · Drop a scope capture screenshot here to overlay
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
