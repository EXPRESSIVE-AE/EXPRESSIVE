import type { Translate } from "../i18n";

export type ToolAccess = "read" | "write" | "interaction" | "memory";

export type NativeTool = "memory" | "web";

export type ToolFeature = "sessions" | "skills" | "skillScripts" | "web" | "render" | "script";

export type ToolStage = "audio" | "song" | "pitch" | "colors" | "areas" | "compare" | "scene" | "paths";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; base64: string }
  | { type: "document"; mediaType: "application/pdf"; base64: string; title: string };

export interface ToolOutcome {
  content: ToolContent[];
  isError: boolean;
}

export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  enum?: Array<string | number>;
  oneOf?: JsonSchema[];
  additionalProperties?: boolean | JsonSchema;
  minItems?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
}

export interface ToolDefinition {
  name: string;
  access: ToolAccess;
  stage?: ToolStage;
  native?: NativeTool;
  feature?: ToolFeature;
  description: string;
  inputSchema: JsonSchema;
  summarize(input: Record<string, unknown>, t: Translate): string;
  describeChanges?(input: Record<string, unknown>, t: Translate): string[];
  execute?(input: Record<string, unknown>): Promise<ToolOutcome>;
}

export function jsonResult(value: unknown): ToolOutcome {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: false };
}

export function jsonError(value: unknown): ToolOutcome {
  return { content: [{ type: "text", text: JSON.stringify(value) }], isError: true };
}
