import Anthropic from "@anthropic-ai/sdk";
import type {
  BetaContentBlockParam,
  BetaMessageParam,
  BetaTextBlockParam,
  BetaTool,
  BetaToolResultBlockParam,
  BetaToolUnion,
  BetaBashCodeExecutionToolResultBlock,
  BetaCodeExecutionToolResultBlock,
  BetaWebFetchToolResultBlock,
  BetaWebSearchToolResultBlock,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { ModelInfo } from "@anthropic-ai/sdk/resources/models";
import type { ToolContent } from "../../tools/types";
import { errorMessage } from "../../util/error";
import { EFFORTS, ProviderError, type ContextBreakdown, type ContextRequest, type HistoryEntry, type ModelOption, type Provider, type StopKind, type ToolCall, type TurnEvent, type TurnOutcome, type TurnRequest, type UserInput } from "../provider";

const PROVIDER_ID = "anthropic";
const MAX_TOKENS = 64000;
const COMPACTION_BETA = "compact-2026-01-12";
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function toModelOption(info: ModelInfo): ModelOption {
  const capabilities = info.capabilities;
  const effort = capabilities?.effort;
  const fallbackModels = (info as ModelInfo & { allowed_fallback_models?: unknown }).allowed_fallback_models;
  return {
    id: info.id,
    label: info.display_name.replace(/^Claude\s+/, ""),
    line: info.line,
    deprecated: info.lifecycle === "deprecated",
    contextWindow: info.max_input_tokens,
    maxOutputTokens: info.max_tokens,
    efforts: effort?.supported ? EFFORTS.filter((level) => effort[level]?.supported === true) : [],
    adaptiveThinking: capabilities?.thinking.types.adaptive.supported === true,
    compaction: capabilities?.context_management.compact_20260112?.supported === true,
    fallback: Array.isArray(fallbackModels) && fallbackModels.length > 0,
    webTools: capabilities?.server_tools.web_search.supported === true,
    dynamicFiltering: capabilities?.code_execution.supported === true,
  };
}

function createClient(apiKey: string): Anthropic {
  return new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
}

async function listModels(apiKey: string): Promise<ModelOption[]> {
  const client = createClient(apiKey);
  const models: ModelOption[] = [];
  try {
    for await (const info of client.models.list({ limit: 100 })) {
      if (info.lifecycle !== "retired") models.push(toModelOption(info));
    }
  } catch (error) {
    throw toProviderError(error);
  }
  return models;
}

const STOP_KINDS: Record<string, StopKind> = {
  end_turn: "end",
  stop_sequence: "end",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
  refusal: "refusal",
  pause_turn: "pause",
};

function historyEntry(role: HistoryEntry["role"], message: BetaMessageParam): HistoryEntry {
  return { provider: PROVIDER_ID, role, data: message };
}

function userBlocks(input: UserInput): BetaTextBlockParam[] {
  const blocks: BetaTextBlockParam[] = [];
  if (input.context) blocks.push({ type: "text", text: input.context });
  if (input.attachments) blocks.push({ type: "text", text: input.attachments });
  if (input.mentions) blocks.push({ type: "text", text: input.mentions });
  blocks.push({ type: "text", text: input.text });
  return blocks;
}

function resultContent(content: ToolContent[]): BetaToolResultBlockParam["content"] {
  return content.map((part) => {
    if (part.type === "text") return { type: "text" as const, text: part.text };
    if (part.type === "image") return { type: "image" as const, source: { type: "base64" as const, media_type: part.mediaType, data: part.base64 } };
    return { type: "document" as const, title: part.title, source: { type: "base64" as const, media_type: part.mediaType, data: part.base64 } };
  });
}

const BASIC_WEB_TOOLS: BetaToolUnion[] = [
  { type: "web_search_20250305", name: "web_search" },
  { type: "web_fetch_20250910", name: "web_fetch" },
];

const FILTERED_WEB_TOOLS: BetaToolUnion[] = [
  { type: "web_search_20260209", name: "web_search" },
  { type: "web_fetch_20260209", name: "web_fetch" },
];

type ServerToolResultBlock = BetaWebSearchToolResultBlock | BetaWebFetchToolResultBlock | BetaCodeExecutionToolResultBlock | BetaBashCodeExecutionToolResultBlock;

const SERVER_TOOL_RESULTS = new Set(["web_search_tool_result", "web_fetch_tool_result", "code_execution_tool_result", "bash_code_execution_tool_result"]);

function isServerToolResult(block: { type: string }): block is ServerToolResultBlock {
  return SERVER_TOOL_RESULTS.has(block.type);
}

function serverToolResult(block: ServerToolResultBlock): TurnEvent {
  const id = block.tool_use_id;
  const content = block.content;
  if (Array.isArray(content)) return { type: "server_tool_result", id, output: content.map((result) => `${result.title}\n${result.url}`).join("\n\n"), failed: false };
  if ("error_code" in content) return { type: "server_tool_result", id, output: content.error_code, failed: true };
  if (content.type === "web_fetch_result") return { type: "server_tool_result", id, output: [content.content.title, content.url].filter(Boolean).join("\n"), failed: false };
  return { type: "server_tool_result", id, output: "stdout" in content ? content.stdout : "", failed: false };
}

function toProviderError(error: unknown): ProviderError {
  if (error instanceof Anthropic.APIUserAbortError) return new ProviderError("aborted", error.message);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return new ProviderError("auth", error.message);
  if (error instanceof Anthropic.RateLimitError) return new ProviderError("rate_limit", error.message);
  if (error instanceof Anthropic.APIConnectionError) return new ProviderError("network", error.message);
  if (error instanceof Anthropic.APIError) return new ProviderError(error.status === 529 ? "overloaded" : "other", error.message);
  return new ProviderError("other", errorMessage(error));
}

function systemBlocks(request: ContextRequest): BetaTextBlockParam[] {
  const system: BetaTextBlockParam[] = [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }];
  if (request.environment) system.push({ type: "text", text: request.environment });
  if (request.instructions) system.push({ type: "text", text: request.instructions });
  return system;
}

function webTools(model: ModelOption): BetaToolUnion[] {
  if (!model.webTools) return [];
  return model.dynamicFiltering ? FILTERED_WEB_TOOLS : BASIC_WEB_TOOLS;
}

function toolDefinitions(request: ContextRequest): BetaToolUnion[] {
  return request.tools.flatMap((tool): BetaToolUnion[] => {
    if (tool.native === "memory") return [{ type: "memory_20250818", name: "memory" }];
    if (tool.native === "web") return webTools(request.model);
    return [{ name: tool.name, description: tool.description, input_schema: tool.inputSchema as BetaTool.InputSchema }];
  });
}

async function measureContext(request: ContextRequest): Promise<ContextBreakdown> {
  const client = createClient(request.apiKey);
  const messages: BetaMessageParam[] = [{ role: "user", content: "." }];
  const count = async (system: BetaTextBlockParam[] | undefined, tools: BetaToolUnion[] | undefined) =>
    (await client.beta.messages.countTokens({ model: request.model.id, messages, ...(system ? { system } : {}), ...(tools ? { tools } : {}) })).input_tokens;
  const full = systemBlocks(request);
  try {
    const [base, system, instructions, tools] = await Promise.all([
      count(undefined, undefined),
      count(full.slice(0, 1), undefined),
      count(full, undefined),
      count(full, toolDefinitions(request)),
    ]);
    return { system: system - base, instructions: instructions - system, tools: tools - instructions };
  } catch (error) {
    throw toProviderError(error);
  }
}

async function runTurn(request: TurnRequest, onEvent: (event: TurnEvent) => void): Promise<TurnOutcome> {
  const client = createClient(request.apiKey);
  const model = request.model;
  const betas = [...(model.compaction ? [COMPACTION_BETA] : []), ...(model.fallback ? [FALLBACK_BETA] : [])];
  const system = systemBlocks(request);
  const tools = toolDefinitions(request);

  try {
    const stream = client.beta.messages.stream(
      {
        model: model.id,
        max_tokens: Math.min(MAX_TOKENS, model.maxOutputTokens ?? MAX_TOKENS),
        ...(betas.length > 0 ? { betas } : {}),
        system,
        tools,
        messages: request.history.map((item) => item.data as BetaMessageParam),
        ...(model.adaptiveThinking ? { thinking: { type: "adaptive" as const, display: "summarized" as const } } : {}),
        ...(request.effort && model.efforts.includes(request.effort) ? { output_config: { effort: request.effort } } : {}),
        ...(model.compaction ? { context_management: { edits: [{ type: "compact_20260112" as const, ...(request.compactionTrigger ? { trigger: { type: "input_tokens" as const, value: request.compactionTrigger } } : {}) }] } } : {}),
        cache_control: { type: "ephemeral" },
        ...(model.fallback ? { fallbacks: "default" as const } : {}),
      },
      { signal: request.signal },
    );

    for await (const event of stream) {
      if (event.type === "content_block_start") {
        const block = event.content_block;
        if (block.type === "thinking") onEvent({ type: "thinking_start", block: event.index });
        else if (block.type === "text") onEvent({ type: "text_start", block: event.index });
        else if (block.type === "tool_use") onEvent({ type: "tool_call", block: event.index, id: block.id, name: block.name });
        else if (block.type === "server_tool_use") onEvent({ type: "server_tool_call", block: event.index, id: block.id, name: block.name });
        else if (isServerToolResult(block)) onEvent(serverToolResult(block));
        else if (block.type === "compaction") onEvent({ type: "compaction" });
        else if (block.type === "fallback") onEvent({ type: "fallback", from: block.from.model, to: block.to.model });
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "thinking_delta") onEvent({ type: "thinking_delta", block: event.index, text: event.delta.thinking });
        else if (event.delta.type === "text_delta") onEvent({ type: "text_delta", block: event.index, text: event.delta.text });
      } else if (event.type === "content_block_stop") {
        const block = stream.currentMessage?.content[event.index];
        if (block?.type === "server_tool_use") onEvent({ type: "server_tool_input", id: block.id, input: (block.input ?? {}) as Record<string, unknown> });
      }
    }

    const message = await stream.finalMessage();
    const toolCalls: ToolCall[] = message.content.flatMap((block) =>
      block.type === "tool_use" ? [{ id: block.id, name: block.name, input: (block.input ?? {}) as Record<string, unknown> }] : [],
    );
    const usage = message.usage;
    return {
      entry: historyEntry("assistant", { role: "assistant", content: message.content as BetaContentBlockParam[] }),
      stop: STOP_KINDS[message.stop_reason ?? ""] ?? "end",
      toolCalls,
      contextTokens: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + usage.output_tokens,
      refusalCategory: message.stop_reason === "refusal" ? (message.stop_details?.category ?? null) : null,
    };
  } catch (error) {
    throw toProviderError(error);
  }
}

export const anthropicProvider: Provider = {
  id: PROVIDER_ID,
  listModels,
  userMessage(input) {
    return historyEntry("user", { role: "user", content: userBlocks(input) });
  },
  toolResults(results, followUp) {
    const content: BetaContentBlockParam[] = results.map((result) => ({
      type: "tool_result",
      tool_use_id: result.callId,
      content: resultContent(result.content),
      ...(result.isError ? { is_error: true } : {}),
    }));
    if (followUp) content.push(...userBlocks(followUp));
    return historyEntry("user", { role: "user", content });
  },
  instructionsUpdate(instructions) {
    return historyEntry("system", { role: "system", content: `The person updated their instructions. From now on, these replace any instructions given earlier:\n\n${instructions}` });
  },
  environmentUpdate(environment) {
    return historyEntry("system", { role: "system", content: `These environment values changed and now apply:\n\n${environment}` });
  },
  skillsUpdate(skills) {
    return historyEntry("system", { role: "system", content: `The installed skills changed. From now on, this replaces any list of skills given earlier:\n\n${skills}` });
  },
  runTurn,
  measureContext,
};
