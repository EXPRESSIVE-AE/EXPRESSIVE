import type { JsonSchema, NativeTool, ToolContent } from "../tools/types";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export interface ModelOption {
  id: string;
  label: string;
  line: string | null;
  deprecated: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  efforts: Effort[];
  adaptiveThinking: boolean;
  compaction: boolean;
  fallback: boolean;
  webTools: boolean;
  dynamicFiltering: boolean;
}

export interface HistoryEntry {
  provider: string;
  role: "user" | "assistant" | "system";
  data: unknown;
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  native?: NativeTool;
}

export interface ToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultInput {
  callId: string;
  content: ToolContent[];
  isError: boolean;
}

export interface UserInput {
  text: string;
  context: string | null;
  attachments: string | null;
  mentions: string | null;
}

export type TurnEvent =
  | { type: "thinking_start"; block: number }
  | { type: "thinking_delta"; block: number; text: string }
  | { type: "text_start"; block: number }
  | { type: "text_delta"; block: number; text: string }
  | { type: "tool_call"; block: number; id: string; name: string }
  | { type: "server_tool_call"; block: number; id: string; name: string }
  | { type: "server_tool_input"; id: string; input: Record<string, unknown> }
  | { type: "server_tool_result"; id: string; output: string; failed: boolean }
  | { type: "fallback"; from: string; to: string }
  | { type: "compaction" };

export type StopKind = "end" | "tool_use" | "max_tokens" | "refusal" | "pause";

export interface TurnOutcome {
  entry: HistoryEntry;
  stop: StopKind;
  toolCalls: ToolCall[];
  contextTokens: number;
  refusalCategory: string | null;
}

export interface ContextRequest {
  apiKey: string;
  model: ModelOption;
  system: string;
  environment: string | null;
  instructions: string | null;
  tools: ToolSpec[];
}

export interface ContextBreakdown {
  system: number;
  instructions: number;
  tools: number;
}

export interface TurnRequest extends ContextRequest {
  effort: Effort | null;
  compactionTrigger: number | null;
  history: HistoryEntry[];
  signal: AbortSignal;
}

export type ProviderErrorKind = "auth" | "rate_limit" | "overloaded" | "network" | "aborted" | "other";

export class ProviderError extends Error {
  constructor(
    readonly kind: ProviderErrorKind,
    message: string,
  ) {
    super(message);
  }
}

export interface Provider {
  id: string;
  listModels(apiKey: string): Promise<ModelOption[]>;
  userMessage(input: UserInput): HistoryEntry;
  toolResults(results: ToolResultInput[], followUp: UserInput | null): HistoryEntry;
  instructionsUpdate(instructions: string): HistoryEntry;
  environmentUpdate(environment: string): HistoryEntry;
  skillsUpdate(skills: string): HistoryEntry;
  runTurn(request: TurnRequest, onEvent: (event: TurnEvent) => void): Promise<TurnOutcome>;
  measureContext(request: ContextRequest): Promise<ContextBreakdown>;
}
