import { jsonError, jsonResult, type ToolOutcome, type ToolStage } from "../../tools/types";
import { findEmptyAreas } from "./areas";
import { analyzeAudioFile } from "./audio";
import { sampleImageColors } from "./colors";
import { compareImages } from "./compare";
import { drawSceneMap } from "./scene";
import { runPathOperation } from "./paths";
import { analyzePitchFile } from "./pitch";
import { analyzeSongFile } from "./song";
import { errorMessage } from "../../util/error";

function parsePrepared(outcome: ToolOutcome): Record<string, unknown> {
  const text = outcome.content.find((part) => part.type === "text");
  return text ? (JSON.parse(text.text) as Record<string, unknown>) : {};
}

async function analyze(stage: ToolStage, input: Record<string, unknown>, prepared: Record<string, unknown>): Promise<ToolOutcome> {
  switch (stage) {
    case "compare":
      return compareImages(prepared, input);
    case "audio":
      return jsonResult({ file: prepared.file, layer_start_time: prepared.layer_start_time, ...(await analyzeAudioFile(String(prepared.url), input)) });
    case "song":
      return jsonResult({ file: prepared.file, layer_start_time: prepared.layer_start_time, ...(await analyzeSongFile(String(prepared.url), input)) });
    case "pitch":
      return jsonResult({ file: prepared.file, layer_start_time: prepared.layer_start_time, ...(await analyzePitchFile(String(prepared.url), input)) });
    case "colors":
      return jsonResult(await sampleImageColors(prepared, input));
    case "areas":
      return jsonResult(await findEmptyAreas(prepared, input));
    case "scene":
      return drawSceneMap(prepared);
    case "paths":
      return runPathOperation(prepared, input);
  }
}

export async function runStage(stage: ToolStage, input: Record<string, unknown>, outcome: ToolOutcome): Promise<ToolOutcome> {
  try {
    return await analyze(stage, input, parsePrepared(outcome));
  } catch (error) {
    return jsonError({ code: `${stage}_analysis_failed`, message: errorMessage(error) });
  }
}
