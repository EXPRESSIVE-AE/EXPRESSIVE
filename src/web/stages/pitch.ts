import { HOP_SECONDS, loadAudioRange } from "./audio";
import { round } from "./round";
import { filter } from "./song";

const LOWEST_HZ = 30;
const HIGHEST_HZ = 4000;
const DEFAULT_MIN_HZ = 60;
const DEFAULT_MAX_HZ = 1000;
const MIN_ANALYSIS_RATE = 11025;
const SAMPLES_PER_SHORTEST_PERIOD = 12;
const ANTI_ALIAS_SHARE = 0.25;
const PERIODICITY_THRESHOLD = 0.15;
const SILENCE_DB = -50;
const SMOOTHING_RADIUS = 2;
const NOTE_TOLERANCE = 0.75;
const MAX_NOTE_GAP_FRAMES = 2;
const MIN_NOTE_SECONDS = 0.06;
const MAX_NOTES = 300;
const DEFAULT_RESOLUTION = 200;
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

interface Note {
  first: number;
  last: number;
  semitone: number;
  values: number[];
}

function hzRange(input: Record<string, unknown>): { low: number; high: number } {
  const clamp = (value: number) => Math.min(HIGHEST_HZ, Math.max(LOWEST_HZ, value));
  const low = clamp(typeof input.min_hz === "number" ? input.min_hz : DEFAULT_MIN_HZ);
  const high = clamp(typeof input.max_hz === "number" ? input.max_hz : DEFAULT_MAX_HZ);
  if (high <= low) throw new Error(`max_hz (${high}) must be higher than min_hz (${low}).`);
  return { low, high };
}

function decimate(samples: Float32Array, sampleRate: number, highestHz: number): { samples: Float32Array; rate: number } {
  const factor = Math.max(1, Math.floor(sampleRate / Math.max(MIN_ANALYSIS_RATE, highestHz * SAMPLES_PER_SHORTEST_PERIOD)));
  if (factor === 1) return { samples, rate: sampleRate };
  const rate = sampleRate / factor;
  const cutoff = rate * ANTI_ALIAS_SHARE;
  const smoothed = filter(filter(samples, sampleRate, "lowpass", cutoff), sampleRate, "lowpass", cutoff);
  const reduced = new Float32Array(Math.floor(samples.length / factor));
  for (let i = 0; i < reduced.length; i++) reduced[i] = smoothed[i * factor]!;
  return { samples: reduced, rate };
}

function levelDb(samples: Float32Array, offset: number, length: number): number {
  let sum = 0;
  for (let i = offset; i < offset + length; i++) sum += samples[i]! ** 2;
  const level = Math.sqrt(sum / length);
  return level > 0 ? 20 * Math.log10(level) : -120;
}

function detectPeriod(samples: Float32Array, offset: number, minLag: number, maxLag: number, normalized: Float32Array): number | null {
  let running = 0;
  for (let lag = 1; lag <= maxLag; lag++) {
    let sum = 0;
    for (let i = offset; i < offset + maxLag; i++) {
      const delta = samples[i]! - samples[i + lag]!;
      sum += delta * delta;
    }
    running += sum;
    normalized[lag] = running > 0 ? (sum * lag) / running : 1;
  }
  let lag = minLag;
  while (lag <= maxLag && normalized[lag]! >= PERIODICITY_THRESHOLD) lag++;
  if (lag > maxLag) return null;
  while (lag < maxLag && normalized[lag + 1]! < normalized[lag]!) lag++;
  if (lag >= maxLag) return lag;
  const before = normalized[lag - 1]!;
  const at = normalized[lag]!;
  const after = normalized[lag + 1]!;
  const curvature = before - 2 * at + after;
  return curvature > 0 ? lag + (0.5 * (before - after)) / curvature : lag;
}

function trackPitch(samples: Float32Array, rate: number, low: number, high: number): Array<number | null> {
  const minLag = Math.max(2, Math.floor(rate / high));
  const maxLag = Math.ceil(rate / low);
  const hop = rate * HOP_SECONDS;
  const count = Math.max(0, Math.floor((samples.length - 2 * maxLag - 1) / hop) + 1);
  const normalized = new Float32Array(maxLag + 1);
  const midi: Array<number | null> = [];
  for (let frame = 0; frame < count; frame++) {
    const offset = Math.round(frame * hop);
    if (levelDb(samples, offset, 2 * maxLag) < SILENCE_DB) {
      midi.push(null);
      continue;
    }
    const period = detectPeriod(samples, offset, minLag, maxLag, normalized);
    const hz = period === null ? null : rate / period;
    midi.push(hz === null || hz < low || hz > high ? null : 69 + 12 * Math.log2(hz / 440));
  }
  return midi;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function smooth(midi: Array<number | null>): Array<number | null> {
  return midi.map((value, frame) => {
    if (value === null) return null;
    const neighbours: number[] = [];
    for (let other = Math.max(0, frame - SMOOTHING_RADIUS); other <= Math.min(midi.length - 1, frame + SMOOTHING_RADIUS); other++) {
      const neighbour = midi[other];
      if (neighbour !== null && neighbour !== undefined) neighbours.push(neighbour);
    }
    return median(neighbours);
  });
}

function findNotes(midi: Array<number | null>): Note[] {
  const notes: Note[] = [];
  let current: Note | null = null;
  for (const [frame, value] of midi.entries()) {
    if (value === null) continue;
    if (current && frame - current.last - 1 <= MAX_NOTE_GAP_FRAMES && Math.abs(value - current.semitone) <= NOTE_TOLERANCE) {
      current.last = frame;
      current.values.push(value);
      continue;
    }
    current = { first: frame, last: frame, semitone: Math.round(value), values: [value] };
    notes.push(current);
  }
  return notes.filter((note) => (note.last - note.first + 1) * HOP_SECONDS >= MIN_NOTE_SECONDS);
}

function noteName(midi: number): string {
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

function contour(midi: Array<number | null>, resolution: number): { bucket: number; values: Array<number | null> } {
  const bucket = Math.max(1, Math.ceil(midi.length / resolution));
  const values: Array<number | null> = [];
  for (let start = 0; start < midi.length; start += bucket) {
    const slice = midi.slice(start, start + bucket);
    const voiced = slice.filter((value): value is number => value !== null);
    values.push(voiced.length * 2 >= slice.length ? round(median(voiced), 2) : null);
  }
  return { bucket, values };
}

export async function analyzePitchFile(url: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { low, high } = hzRange(input);
  const range = await loadAudioRange(url, input);
  const { samples, rate } = decimate(range.samples, range.sampleRate, high);
  const span = Math.ceil(rate / low) / rate;
  const midi = smooth(trackPitch(samples, rate, low, high));
  if (midi.length === 0) throw new Error(`The range is too short to measure pitches down to ${low} Hz; it needs more than ${round(2 * span, 2)} seconds.`);
  const resolution = typeof input.resolution === "number" ? Math.min(1000, Math.max(20, input.resolution)) : DEFAULT_RESOLUTION;
  const time = (frame: number) => round(Math.min(range.to, range.from + frame * HOP_SECONDS + span));
  const voiced = midi.filter((value): value is number => value !== null);
  const notes = findNotes(midi).map((note) => {
    const centre = median(note.values);
    const semitone = Math.round(centre);
    return { start: time(note.first), end: time(note.last + 1), note: noteName(semitone), midi: semitone, cents: Math.round((centre - semitone) * 100) };
  });
  const pitches = notes.map((note) => note.midi);
  const shape = contour(midi, resolution);
  return {
    duration: round(range.duration),
    analysed_range: { from: round(range.from), to: round(range.to) },
    searched_hz: { min: low, max: high },
    voiced_ratio: round(voiced.length / midi.length, 2),
    range: notes.length > 0 ? { lowest: noteName(Math.min(...pitches)), highest: noteName(Math.max(...pitches)), median: noteName(Math.round(median(voiced))) } : null,
    notes: notes.slice(0, MAX_NOTES),
    note_count: notes.length,
    contour: { start: time(0), step: round(shape.bucket * HOP_SECONDS), midi: shape.values },
  };
}
