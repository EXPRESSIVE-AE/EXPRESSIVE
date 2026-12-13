import { askUser } from "./ask-user";
import { memory } from "./memory";
import { analyzeAudio, analyzePitch, analyzeSongStructure, getAudioActivity } from "./read/audio";
import { findEmptyAreas, sampleColors } from "./read/colors";
import { cornerPinFromPoints, getLayerBounds } from "./read/layout";
import { listPresets } from "./read/presets";
import { findLayers, getUsedFonts } from "./read/project-insight";
import { sampleProperty } from "./read/sampling";
import { openInViewer } from "./read/viewer";
import { alignLayers } from "./write/align";
import { downloadFile } from "./write/download";
import { setEaseCurve } from "./write/ease-curve";
import { drawShape } from "./write/draw-shape";
import { splitText, textToShapes } from "./write/decompose";
import { splitShapes } from "./write/split-shapes";
import { pathOperations } from "./write/path-operations";
import { getCompHierarchy } from "./read/hierarchy";
import { compareFrames } from "./read/compare";
import { listFolder, readFile } from "./read/files";
import { findExpressionErrors, findProperties } from "./read/property-search";
import { retimeKeyframes } from "./write/retime";
import { saveFrame } from "./write/save-frame";
import { applyPreset, duplicateComp, editFootage, editParagraphs } from "./write/misc";
import { getComp } from "./read/comp";
import { getKeyframes } from "./read/keyframes";
import { getLayerFrame, getMediaFrame, getMediaFrames, getMediaInfo } from "./read/media";
import { getModelInfo } from "./read/model";
import { getCameraView, getSceneMap } from "./read/scene";
import { getProject } from "./read/project";
import { getProperties } from "./read/properties";
import { checkGlyphs, getRenderQueue, listEffects, listFonts } from "./read/catalog";
import { getSelection } from "./read/selection";
import { readSkill } from "./read/skills";
import { runSkillScript } from "./write/skill-script";
import { writeSkill } from "./write/write-skill";
import { listSessionsTool, readSession, searchSessions } from "./read/sessions";
import { runScript } from "./run-script";
import type { ToolDefinition } from "./types";
import { editItems } from "./write/edit-items";
import { editLayers } from "./write/edit-layers";
import { editProperties } from "./write/edit-properties";
import { editRenderQueue } from "./write/edit-render-queue";
import { renderQueue } from "./write/render";

export const TOOLS: readonly ToolDefinition[] = [
  getSelection,
  getProject,
  getComp,
  getCompHierarchy,
  getProperties,
  getKeyframes,
  sampleProperty,
  getLayerBounds,
  cornerPinFromPoints,
  findLayers,
  findProperties,
  findExpressionErrors,
  getUsedFonts,
  getMediaInfo,
  getMediaFrame,
  getMediaFrames,
  getLayerFrame,
  getCameraView,
  getSceneMap,
  getModelInfo,
  sampleColors,
  findEmptyAreas,
  compareFrames,
  analyzeAudio,
  analyzeSongStructure,
  analyzePitch,
  getAudioActivity,
  listEffects,
  listFonts,
  checkGlyphs,
  listPresets,
  readFile,
  listFolder,
  getRenderQueue,
  listSessionsTool,
  searchSessions,
  readSession,
  openInViewer,
  editProperties,
  editLayers,
  editItems,
  editRenderQueue,
  renderQueue,
  editParagraphs,
  alignLayers,
  applyPreset,
  duplicateComp,
  editFootage,
  retimeKeyframes,
  setEaseCurve,
  drawShape,
  splitText,
  textToShapes,
  splitShapes,
  pathOperations,
  saveFrame,
  downloadFile,
  runScript,
  readSkill,
  runSkillScript,
  writeSkill,
  memory,
  askUser,
];

const BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function findTool(name: string): ToolDefinition | undefined {
  return BY_NAME.get(name);
}
