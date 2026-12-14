import type { Attachment, TranscriptItem } from "../agent/transcript";
import type { Language } from "../i18n";
import type { Effort, HistoryEntry, ToolSpec } from "../providers/provider";
import type { ToolAccess, ToolFeature, ToolOutcome, ToolStage } from "../tools/types";
import type { PathOperationWrite } from "../tools/write/path-operations";
import type { ConnectorConfig, Settings, ThemeSetting } from "./settings";

export interface HostTool extends ToolSpec {
  access: ToolAccess;
  stage?: ToolStage;
  feature?: ToolFeature;
  connector?: string;
}

export interface ConnectorToolInfo {
  name: string;
  readOnly: boolean;
}

export interface ConnectorStatus {
  id: string;
  connected: boolean;
  error: string | null;
  tools: ConnectorToolInfo[];
}

export interface SessionSearchResult {
  session: SessionSummary;
  excerpt: string | null;
}

export interface SkillFile {
  path: string;
  kind: "doc" | "script" | "resource";
}

export interface SkillInfo {
  name: string;
  description: string;
  files: SkillFile[];
}

export interface SkillPreview extends SkillInfo {
  exists: boolean;
}

export interface ConnectorSync {
  statuses: ConnectorStatus[];
  tools: HostTool[];
}

export interface HostTheme {
  background: string;
  text: string;
  textSecondary: string;
  border: string;
  accent: string;
  accentHover: string;
}

export interface ProjectInfo {
  id: string | null;
  name: string;
  saved: boolean;
}

export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  projectId: string;
  projectName: string | null;
}

export type EnvironmentValues = Record<string, string>;

export interface StorageCheck {
  data: string | null;
  output: string | null;
  outputPath: string;
}

export interface MentionItem {
  kind: "layer" | "composition" | "footage";
  id: number;
  name: string;
  detail: string;
  group: string;
  reference: string;
}

export interface MemoryFile {
  path: string;
  modified: number;
}

export interface SessionRecord {
  id: string;
  projectId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  providerId: string;
  model: string;
  effort: Effort;
  systemPrompt: string;
  tools: ToolSpec[];
  baseInstructions: string | null;
  appliedInstructions: string | null;
  baseEnvironment: EnvironmentValues | null;
  appliedEnvironment: EnvironmentValues | null;
  appliedSkills: string | null;
  history: HistoryEntry[];
  transcript: TranscriptItem[];
  contextTokens: number;
}

export interface HostApi {
  hello(): { locale: string; version: string; platform: "darwin" | "win32"; tools: HostTool[]; theme: HostTheme };
  theme(mode: ThemeSetting): HostTheme;
  captureContext(): string;
  checkStorage(): StorageCheck;
  captureEnvironment(): EnvironmentValues;
  listMentionables(query: string): MentionItem[];
  describeTool(params: { name: string; input: Record<string, unknown>; language: Language }): { summary: string; changes: string[] };
  runTool(params: { name: string; input: Record<string, unknown> }): ToolOutcome;
  writePathOperation(params: PathOperationWrite): ToolOutcome;
  loadSettings(): Settings;
  saveSettings(settings: Settings): void;
  loadApiKey(): string | null;
  saveApiKey(key: string): void;
  removeApiKey(): void;
  readProject(): ProjectInfo;
  ensureProjectId(): string;
  listSessions(): SessionSummary[];
  loadSession(params: { projectId: string; id: string }): SessionRecord | null;
  saveSession(session: SessionRecord): void;
  deleteSession(params: { projectId: string; id: string }): void;
  deleteProjectSessions(projectId: string): void;
  searchSessions(query: string): SessionSearchResult[];
  pickFiles(): Attachment[];
  attachPaths(paths: string[]): Attachment[];
  listMemory(): MemoryFile[];
  readMemory(path: string): string;
  saveMemory(params: { path: string; text: string }): void;
  deleteMemory(path: string): void;
  openUrl(url: string): void;
  syncConnectors(connectors: ConnectorConfig[]): ConnectorSync;
  saveConnectorToken(params: { id: string; token: string | null }): void;
  listSkills(): SkillInfo[];
  previewSkillArchive(): SkillPreview | null;
  installSkill(): void;
  discardSkill(): void;
  deleteSkill(name: string): void;
  exportSkill(name: string): boolean;
}

export type HostMethod = keyof HostApi;
export type HostParams<M extends HostMethod> = Parameters<HostApi[M]> extends [infer P] ? P : undefined;
export type HostResult<M extends HostMethod> = ReturnType<HostApi[M]>;

export type HostRequest = { kind: "request"; id: number; method: HostMethod; params: unknown };
export type HostResponse = { kind: "response"; id: number; ok: true; result: unknown } | { kind: "response"; id: number; ok: false; error: string };
export type HostEvent = { kind: "event"; name: "panel_shown" };
