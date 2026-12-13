import { estimateTempo, frameEnergies, HOP_SECONDS, loadAudioRange, ONSET_DELAY, onsetStrength, type Tempo } from "./audio";
import { round } from "./round";

const BEATS_PER_BAR = 4;
const LOW_CUTOFF = 200;
const HIGH_CUTOFF = 2000;
const MIN_TEMPO_CONFIDENCE = 0.1;
const WINDOW_SECONDS = 2;
const CONTEXT_UNITS = 4;
const MIN_SECTION_UNITS = 4;
const MAX_BARS = 400;
const DEFAULT_RESOLUTION = 120;

type Filter = "lowpass" | "highpass";

interface Bands {
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
}

interface SongStructure {
  tempo: { bpm: number; confidence: number } | null;
  bars: number[];
  bar_count: number;
  downbeat_confidence: number | null;
  sections: Array<Record<string, unknown>>;
  band_envelope: { start: number; step: number; low: number[]; mid: number[]; high: number[] };
}

export function filter(samples: Float32Array, sampleRate: number, type: Filter, cutoff: number): Float32Array {
  const omega = (2 * Math.PI * cutoff) / sampleRate;
  const cosine = Math.cos(omega);
  const alpha = Math.sin(omega) / Math.SQRT2;
  const edge = type === "lowpass" ? (1 - cosine) / 2 : (1 + cosine) / 2;
  const b0 = edge / (1 + alpha);
  const b1 = ((type === "lowpass" ? 2 : -2) * edge) / (1 + alpha);
  const a1 = (-2 * cosine) / (1 + alpha);
  const a2 = (1 - alpha) / (1 + alpha);
  const output = new Float32Array(samples.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < samples.length; i++) {
    const x = samples[i]!;
    const y = b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    output[i] = y;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
  }
  return output;
}

function bandEnergies(samples: Float32Array, sampleRate: number): Bands {
  const aboveLow = filter(samples, sampleRate, "highpass", LOW_CUTOFF);
  return {
    low: frameEnergies(filter(samples, sampleRate, "lowpass", LOW_CUTOFF), sampleRate),
    mid: frameEnergies(filter(aboveLow, sampleRate, "lowpass", HIGH_CUTOFF), sampleRate),
    high: frameEnergies(filter(samples, sampleRate, "highpass", HIGH_CUTOFF), sampleRate),
  };
}

function findDownbeat(lowStrength: Float32Array, tempo: Tempo): { offset: number; confidence: number } {
  const scores = new Array<number>(BEATS_PER_BAR).fill(0);
  for (let beat = 0, position = tempo.phase; position < lowStrength.length; beat++, position += tempo.period) {
    const frame = Math.round(position);
    let accent = 0;
    for (let i = Math.max(0, frame - 2); i <= Math.min(lowStrength.length - 1, frame + 2); i++) accent = Math.max(accent, lowStrength[i]!);
    scores[beat % BEATS_PER_BAR]! += accent;
  }
  const best = Math.max(...scores);
  const total = scores.reduce((sum, score) => sum + score, 0);
  if (total === 0) return { offset: 0, confidence: 0 };
  const expected = total / BEATS_PER_BAR;
  return { offset: scores.indexOf(best), confidence: round(Math.min(1, (best - expected) / expected), 2) };
}

function mean(values: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += values[i]!;
  return end > start ? sum / (end - start) : 0;
}

function distance(a: number[], b: number[]): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += (a[i]! - b[i]!) ** 2;
  return Math.sqrt(sum);
}

function average(vectors: number[][]): number[] {
  return vectors[0]!.map((_, dimension) => vectors.reduce((sum, vector) => sum + vector[dimension]!, 0) / vectors.length);
}

function sectionStarts(features: number[][]): { starts: number[]; threshold: number } {
  const novelty = features.map((_, unit) => {
    if (unit < MIN_SECTION_UNITS || unit > features.length - MIN_SECTION_UNITS) return 0;
    const before = average(features.slice(Math.max(0, unit - CONTEXT_UNITS), unit));
    const after = average(features.slice(unit, unit + CONTEXT_UNITS));
    return distance(before, after);
  });
  const typical = novelty.reduce((sum, value) => sum + value, 0) / novelty.length;
  const spread = Math.sqrt(novelty.reduce((sum, value) => sum + (value - typical) ** 2, 0) / novelty.length);
  const threshold = typical + spread;
  const starts = [0];
  const candidates = novelty.map((value, unit) => ({ value, unit })).sort((a, b) => b.value - a.value);
  for (const { value, unit } of candidates) {
    if (value <= threshold || value === 0) break;
    if (starts.every((other) => Math.abs(other - unit) >= MIN_SECTION_UNITS)) starts.push(unit);
  }
  return { starts: starts.sort((a, b) => a - b), threshold };
}

function labelSections(sections: number[][], threshold: number): string[] {
  const groups: number[][][] = [];
  return sections.map((features) => {
    let group = groups.findIndex((members) => distance(average(members), features) <= threshold);
    if (group < 0) group = groups.push([]) - 1;
    groups[group]!.push(features);
    return String.fromCharCode(65 + (group % 26));
  });
}

function envelope(energies: Float32Array, resolution: number): number[] {
  const bucket = Math.max(1, Math.ceil(energies.length / resolution));
  const peaks: number[] = [];
  for (let i = 0; i < energies.length; i += bucket) {
    let peak = 0;
    for (let j = i; j < Math.min(energies.length, i + bucket); j++) peak = Math.max(peak, energies[j]!);
    peaks.push(peak);
  }
  const loudest = Math.max(...peaks, 1e-9);
  return peaks.map((peak) => round(peak / loudest, 2));
}

export function analyzeSong(samples: Float32Array, sampleRate: number, from: number, resolution: number): SongStructure {
  const bands = bandEnergies(samples, sampleRate);
  const overall = frameEnergies(samples, sampleRate);
  const frames = overall.length;

  const strength = onsetStrength(overall);
  const tempo = estimateTempo(strength);
  const steady = tempo !== null && tempo.confidence > MIN_TEMPO_CONFIDENCE;
  const unitPositions: number[] = [];
  let downbeatConfidence: number | null = null;
  if (steady) {
    const downbeat = findDownbeat(onsetStrength(bands.low), tempo);
    downbeatConfidence = downbeat.confidence;
    for (let position = tempo.phase + downbeat.offset * tempo.period; position < frames; position += tempo.period * BEATS_PER_BAR) unitPositions.push(position);
  } else {
    for (let position = 0; position < frames; position += WINDOW_SECONDS / HOP_SECONDS) unitPositions.push(position);
  }
  const unitStarts = unitPositions.map(Math.round);
  const end = from + samples.length / sampleRate;
  const time = (position: number) => round(Math.min(end, from + position * HOP_SECONDS + (steady ? ONSET_DELAY : 0)));

  const unitEnd = (unit: number) => unitStarts[unit + 1] ?? frames;
  const level = (energies: Float32Array, start: number, end: number) => Math.log1p(mean(energies, start, end) * 100);
  const features = unitStarts.map((start, unit) => [level(bands.low, start, unitEnd(unit)), level(bands.mid, start, unitEnd(unit)), level(bands.high, start, unitEnd(unit))]);

  const sections: Array<Record<string, unknown>> = [];
  if (features.length > 0) {
    const { starts, threshold } = sectionStarts(features);
    const ranges = starts.map((start, index) => ({ start, end: starts[index + 1] ?? features.length }));
    const labels = labelSections(ranges.map((range) => average(features.slice(range.start, range.end))), threshold);
    const energies = ranges.map((range) => mean(overall, unitStarts[range.start]!, unitEnd(range.end - 1)));
    const loudest = Math.max(...energies, 1e-9);
    const share = (energies: Float32Array, range: { start: number; end: number }, total: number) => round(mean(energies, unitStarts[range.start]!, unitEnd(range.end - 1)) / total, 2);
    for (const [index, range] of ranges.entries()) {
      const first = unitStarts[range.start]!;
      const last = unitEnd(range.end - 1);
      const total = Math.max(1e-9, mean(bands.low, first, last) + mean(bands.mid, first, last) + mean(bands.high, first, last));
      sections.push({
        start: index === 0 ? round(from) : time(first),
        end: range.end === features.length ? round(end) : time(last),
        ...(steady ? { bars: range.end - range.start } : {}),
        label: labels[index],
        energy: round(energies[index]! / loudest, 2),
        balance: { low: share(bands.low, range, total), mid: share(bands.mid, range, total), high: share(bands.high, range, total) },
      });
    }
  }

  const step = Math.max(1, Math.ceil(frames / resolution)) * HOP_SECONDS;
  return {
    tempo: tempo ? { bpm: tempo.bpm, confidence: tempo.confidence } : null,
    bars: steady ? unitPositions.slice(0, MAX_BARS).map(time) : [],
    bar_count: steady ? unitPositions.length : 0,
    downbeat_confidence: downbeatConfidence,
    sections,
    band_envelope: { start: round(from), step: round(step), low: envelope(bands.low, resolution), mid: envelope(bands.mid, resolution), high: envelope(bands.high, resolution) },
  };
}

export async function analyzeSongFile(url: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { samples, sampleRate, duration, from, to } = await loadAudioRange(url, input);
  const resolution = typeof input.resolution === "number" ? Math.min(400, Math.max(20, input.resolution)) : DEFAULT_RESOLUTION;
  return { duration: round(duration), analysed_range: { from: round(from), to: round(to) }, beats_per_bar: BEATS_PER_BAR, ...analyzeSong(samples, sampleRate, from, resolution) };
}
