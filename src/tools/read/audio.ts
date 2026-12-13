import type { Layer } from "aftereffects";
import { findItem, findLayer, isFootage } from "../../ae/host";
import { round } from "../../ae/time";
import { stageForWeb } from "../../host/files";
import activityDescription from "../../prompts/tools/get_audio_activity.md";
import analyzeDescription from "../../prompts/tools/analyze_audio.md";
import songDescription from "../../prompts/tools/analyze_song_structure.md";
import pitchDescription from "../../prompts/tools/analyze_pitch.md";
import { itemLabel, layerLabel } from "../describe";
import { ToolError } from "../errors";
import { has, num, obj, optNum, str, type Input } from "../input";
import type { JsonSchema, ToolDefinition } from "../types";
import { runRead } from "./run-read";

const MAX_ACTIVITY_SAMPLES = 4000;

export const getAudioActivity: ToolDefinition = {
  name: "get_audio_activity",
  access: "read",
  description: activityDescription,
  inputSchema: {
    type: "object",
    properties: { layer_id: { type: "integer" }, from: { type: "number" }, to: { type: "number" } },
    required: ["layer_id"],
  },
  summarize(input, t) {
    return t("tool.get_audio_activity", { target: layerLabel(input.layer_id) });
  },
  execute(input) {
    return runRead(() => {
      const layer = findLayer(num(input, "layer_id"));
      if (!layer.audioActiveAtTime || !layer.hasAudio) throw new ToolError("no_audio", `Layer ${layer.id} ("${layer.name}") has no audio.`);
      const comp = layer.containingComp;
      const from = Math.max(0, optNum(input, "from") ?? 0);
      const to = Math.min(comp.duration, optNum(input, "to") ?? comp.duration);
      const step = Math.max(comp.frameDuration, (to - from) / MAX_ACTIVITY_SAMPLES);
      const intervals: Array<{ start: number; end: number }> = [];
      let start: number | null = null;
      for (let time = from; time <= to + 1e-9; time += step) {
        const active = layer.audioActiveAtTime(time);
        if (active && start === null) start = time;
        if (!active && start !== null) {
          intervals.push({ start: round(start), end: round(time) });
          start = null;
        }
      }
      if (start !== null) intervals.push({ start: round(start), end: round(to) });
      return { layer_id: layer.id, name: layer.name, audio_enabled: layer.audioEnabled ?? false, active_intervals: intervals };
    });
  },
};

function sourceFile(input: Record<string, unknown>): { file: string; name: string; offset: number | null } {
  const source = obj(input, "source");
  if (has(source, "path")) {
    const file = str(source, "path");
    return { file, name: file.split(/[\\/]/).pop() ?? file, offset: null };
  }
  if (has(source, "item_id")) {
    const item = findItem(num(source, "item_id"));
    if (!isFootage(item) || !item.file) throw new ToolError("no_file", `Item ${item.id} ("${item.name}") is not footage backed by a file.`);
    return { file: item.file, name: item.name, offset: null };
  }
  if (has(source, "layer_id")) {
    const layer: Layer = findLayer(num(source, "layer_id"));
    const item = layer.source;
    if (!item || !isFootage(item) || !item.file) throw new ToolError("no_file", `Layer ${layer.id} ("${layer.name}") does not use footage backed by a file.`);
    return { file: item.file, name: item.name, offset: layer.startTime };
  }
  throw new ToolError("invalid_input", `"source" must contain path, item_id or layer_id.`);
}

function sourceLabel(input: Input): string {
  const source = (input.source ?? {}) as Input;
  if (typeof source.path === "string") return source.path.split(/[\\/]/).pop() ?? "";
  return source.item_id !== undefined ? itemLabel(source.item_id) : layerLabel(source.layer_id);
}

async function stageAudio(input: Input): Promise<Input> {
  const { file, name, offset } = sourceFile(input);
  return { url: await stageForWeb(file), file, name, layer_start_time: offset };
}

const mediaSourceSchema: JsonSchema = {
  type: "object",
  description: "{\"path\": absolute file path}, {\"item_id\": footage item}, or {\"layer_id\": layer whose footage to use}.",
  properties: { path: { type: "string" }, item_id: { type: "integer" }, layer_id: { type: "integer" } },
};

export const analyzeAudio: ToolDefinition = {
  name: "analyze_audio",
  access: "read",
  stage: "audio",
  description: analyzeDescription,
  inputSchema: {
    type: "object",
    properties: {
      source: mediaSourceSchema,
      from: { type: "number", description: "Start of the analysed range in seconds of the source. Default 0." },
      to: { type: "number", description: "End of the analysed range in seconds of the source. Default the end." },
      resolution: { type: "integer", minimum: 20, maximum: 400, description: "Number of points in the loudness envelope. Default 120." },
    },
    required: ["source"],
  },
  summarize(input, t) {
    return t("tool.analyze_audio", { source: sourceLabel(input) });
  },
  execute(input) {
    return runRead(() => stageAudio(input));
  },
};

export const analyzeSongStructure: ToolDefinition = {
  name: "analyze_song_structure",
  access: "read",
  stage: "song",
  description: songDescription,
  inputSchema: {
    type: "object",
    properties: {
      source: mediaSourceSchema,
      from: { type: "number", description: "Start of the analysed range in seconds of the source. Default 0." },
      to: { type: "number", description: "End of the analysed range in seconds of the source. Default the end." },
      resolution: { type: "integer", minimum: 20, maximum: 400, description: "Number of points in each band envelope. Default 120." },
    },
    required: ["source"],
  },
  summarize(input, t) {
    return t("tool.analyze_song_structure", { source: sourceLabel(input) });
  },
  execute(input) {
    return runRead(() => stageAudio(input));
  },
};

export const analyzePitch: ToolDefinition = {
  name: "analyze_pitch",
  access: "read",
  stage: "pitch",
  description: pitchDescription,
  inputSchema: {
    type: "object",
    properties: {
      source: mediaSourceSchema,
      from: { type: "number", description: "Start of the analysed range in seconds of the source. Default 0." },
      to: { type: "number", description: "End of the analysed range in seconds of the source. Default the end." },
      min_hz: { type: "number", minimum: 30, maximum: 4000, description: "Lowest fundamental frequency searched, in hertz. Default 60." },
      max_hz: { type: "number", minimum: 30, maximum: 4000, description: "Highest fundamental frequency searched, in hertz. Default 1000." },
      resolution: { type: "integer", minimum: 20, maximum: 1000, description: "Number of points in the pitch contour. Default 200." },
    },
    required: ["source"],
  },
  summarize(input, t) {
    return t("tool.analyze_pitch", { source: sourceLabel(input) });
  },
  execute(input) {
    return runRead(() => stageAudio(input));
  },
};
