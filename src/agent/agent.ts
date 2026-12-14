import type { MessageKey } from "../i18n";
import { provider } from "../providers";
import { ProviderError, type ModelOption, type ProviderErrorKind, type ToolCall, type ToolResultInput, type ToolSpec, type TurnEvent, type TurnOutcome, type UserInput } from "../providers/provider";
import type { EnvironmentValues, HostTool, SessionRecord, SkillInfo } from "../shared/protocol";
import { compactionTrigger, effectiveEffort, type Settings } from "../shared/settings";
import { readQuestions, type Answer } from "../tools/ask-user";
import { jsonError, jsonResult, type ToolOutcome, type ToolStage } from "../tools/types";
import { errorMessage } from "../util/error";
import { randomId } from "../util/id";
import { changedKeys, renderEnvironment } from "./environment";
import { buildSystemPrompt, buildToolSpecs, skillsPrompt, type FeatureSettings } from "./prompt";
import type { AppliedState, Attachment, Mention, ToolItem, TranscriptItem, UserAnchor } from "./transcript";

export type AgentPreferences = FeatureSettings & Pick<Settings, "model" | "effort" | "compactionRatio" | "permissionMode">;

export interface AgentEnvironment {
  apiKey(): string | null;
  preferences(): AgentPreferences;
  model(id: string): ModelOption | null;
  instructions(): string | null;
  tools(): HostTool[];
  skills(): SkillInfo[];
  projectId(): Promise<string>;
  captureContext(): Promise<string>;
  captureEnvironment(): Promise<EnvironmentValues>;
  describeTool(name: string, input: Record<string, unknown>): Promise<{ summary: string; changes: string[] }>;
  runTool(name: string, input: Record<string, unknown>): Promise<ToolOutcome>;
  runStage(stage: ToolStage, input: Record<string, unknown>, prepared: ToolOutcome): Promise<ToolOutcome>;
  saveSession(session: SessionRecord): Promise<void>;
}

export interface OutgoingMessage {
  id: string;
  text: string;
  attachments: Attachment[];
  mentions: Mention[];
  context: string | null;
  environment: EnvironmentValues | null;
}

export interface AgentState {
  session: SessionRecord | null;
  running: boolean;
  queue: OutgoingMessage[];
  pendingNow: OutgoingMessage[];
  editingQueued: string | null;
  restoredDraft: { id: string; text: string } | null;
}

type Decision = { kind: "approved" } | { kind: "rejected"; reason: string } | { kind: "answered"; answers: Answer[] } | { kind: "interrupted" };

const INTERRUPTED = "The person stopped the task before this tool ran.";

function renderAttachments(attachments: Attachment[]): string | null {
  if (attachments.length === 0) return null;
  const lines = attachments.map((file) => `- ${file.kind} "${file.name}" path: ${JSON.stringify(file.path)}`);
  return `<attachments>\n${lines.join("\n")}\n</attachments>`;
}

function renderMentions(mentions: Mention[]): string | null {
  if (mentions.length === 0) return null;
  return `<mentions>\n${mentions.map((mention) => `@${mention.label}: ${mention.reference}`).join("\n")}\n</mentions>`;
}

function presentMentions(text: string, mentions: Mention[]): Mention[] {
  return mentions.filter((mention, index) => text.includes(`@${mention.label}`) && mentions.findIndex((other) => other.label === mention.label) === index);
}

function combine(messages: OutgoingMessage[]): OutgoingMessage {
  const last = messages[messages.length - 1]!;
  return {
    id: last.id,
    text: messages.map((message) => message.text).join("\n\n"),
    attachments: messages.flatMap((message) => message.attachments),
    mentions: messages.flatMap((message) => message.mentions),
    context: last.context,
    environment: last.environment,
  };
}

function textOf(outcome: ToolOutcome): string {
  return outcome.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

function imageOf(outcome: ToolOutcome): string | null {
  const image = outcome.content.find((part) => part.type === "image");
  return image && image.type === "image" ? image.base64 : null;
}

const FAILURE_NOTICES: Partial<Record<ProviderErrorKind, MessageKey>> = {
  aborted: "notice.stopped",
  auth: "notice.auth",
  rate_limit: "notice.rateLimit",
  overloaded: "notice.overloaded",
  network: "notice.network",
};

const UNREADABLE_CONTEXT = "<ae_context>\nunreadable\n</ae_context>";

export class Agent {
  private state: AgentState = { session: null, running: false, queue: [], pendingNow: [], editingQueued: null, restoredDraft: null };
  private readonly listeners = new Set<() => void>();
  private readonly waiters = new Map<string, (decision: Decision) => void>();
  private readonly blockItems = new Map<number, string>();
  private activeThinking: string | null = null;
  private abort: AbortController | null = null;
  private readonly serverCalls = new Set<string>();
  private stopRequested = false;
  private saving: Promise<void> = Promise.resolve();
  private emitScheduled = false;

  constructor(private readonly env: AgentEnvironment) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): AgentState => this.state;

  openSession(session: SessionRecord | null): void {
    if (this.state.running) return;
    this.update({ session, queue: [], pendingNow: [], editingQueued: null });
  }

  holdQueued(id: string): boolean {
    if (!this.isQueued(id)) return false;
    this.update({ editingQueued: id });
    return true;
  }

  saveQueued(id: string, text: string): void {
    const revise = (messages: OutgoingMessage[]) => messages.map((message) => (message.id === id ? { ...message, text, mentions: presentMentions(text, message.mentions) } : message));
    this.update({ queue: revise(this.state.queue), pendingNow: revise(this.state.pendingNow) });
    this.releaseQueued();
  }

  cancelQueued(id: string): void {
    const remaining = (messages: OutgoingMessage[]) => messages.filter((message) => message.id !== id);
    this.update({ queue: remaining(this.state.queue), pendingNow: remaining(this.state.pendingNow) });
    if (this.state.editingQueued === id) this.releaseQueued();
  }

  releaseQueued(): void {
    this.update({ editingQueued: null });
    if (!this.state.running && this.isWaiting()) void this.run(async () => {});
  }

  private isQueued(id: string): boolean {
    return [...this.state.pendingNow, ...this.state.queue].some((message) => message.id === id);
  }

  private isWaiting(): boolean {
    return this.state.pendingNow.length > 0 || this.state.queue.length > 0;
  }

  send(text: string, attachments: Attachment[], mentions: Mention[] = []): Promise<void> {
    return this.submit("queue", text, attachments, mentions);
  }

  sendNow(text: string, attachments: Attachment[], mentions: Mention[] = []): Promise<void> {
    return this.submit("pendingNow", text, attachments, mentions);
  }

  private async submit(list: "queue" | "pendingNow", text: string, attachments: Attachment[], mentions: Mention[]): Promise<void> {
    const message = await this.outgoing(text, attachments, mentions);
    if (this.state.running) this.update({ [list]: [...this.state[list], message] });
    else void this.run(() => this.turn(message));
  }

  async edit(itemId: string, text: string): Promise<void> {
    const found = this.anchored(itemId);
    if (!found) return;
    const { index, item, anchor } = found;
    this.rewind(index, anchor.historyStart, anchor.before);
    const message = await this.outgoing(text, item.attachments, item.mentions);
    void this.run(() => this.turn(message));
  }

  regenerate(): void {
    const last = [...(this.state.session?.transcript ?? [])].reverse().find((item) => item.kind === "user" && item.anchor);
    const found = last ? this.anchored(last.id) : null;
    if (!found) return;
    this.rewind(found.index + 1, found.anchor.historyEnd, found.anchor.after);
    void this.run(() => this.loop());
  }

  async promptParts(): Promise<{ system: string; environment: string | null; instructions: string | null; tools: ToolSpec[] }> {
    const session = this.state.session;
    if (session) {
      return { system: session.systemPrompt, environment: this.requestEnvironment(session.baseEnvironment), instructions: session.baseInstructions, tools: session.tools };
    }
    const environment = await this.env.captureEnvironment().catch(() => null);
    return { system: this.systemPrompt(), environment: this.requestEnvironment(environment), instructions: this.env.instructions(), tools: this.toolSpecs() };
  }

  private requestEnvironment(environment: EnvironmentValues | null): string {
    return renderEnvironment({ ...environment, permission_mode: this.env.preferences().permissionMode });
  }

  private systemPrompt(): string {
    return buildSystemPrompt(this.env.preferences(), this.env.tools(), this.env.skills());
  }

  private toolSpecs(): ToolSpec[] {
    return buildToolSpecs(this.env.preferences(), this.env.tools());
  }

  private skillsSection(tools: ToolSpec[]): string | null {
    return skillsPrompt(this.env.skills(), tools.some((tool) => tool.name === "run_skill_script"));
  }

  private anchored(itemId: string): { index: number; item: Extract<TranscriptItem, { kind: "user" }>; anchor: UserAnchor } | null {
    const transcript = this.state.session?.transcript ?? [];
    const index = transcript.findIndex((item) => item.id === itemId);
    const item = transcript[index];
    if (this.state.running || !item || item.kind !== "user" || !item.anchor) return null;
    return { index, item, anchor: item.anchor };
  }

  private rewind(transcriptLength: number, historyLength: number, applied: AppliedState): void {
    this.mutate((current) => {
      current.transcript = current.transcript.slice(0, transcriptLength);
      current.history = current.history.slice(0, historyLength);
      current.appliedInstructions = applied.instructions;
      current.appliedEnvironment = applied.environment;
      current.appliedSkills = applied.skills ?? null;
    });
    this.persist();
  }

  stop(): void {
    if (!this.state.running) return;
    this.stopRequested = true;
    this.abort?.abort();
    for (const resolve of this.waiters.values()) resolve({ kind: "interrupted" });
    this.waiters.clear();
    const held = [...this.state.pendingNow, ...this.state.queue];
    this.update({
      queue: [],
      pendingNow: [],
      editingQueued: null,
      restoredDraft: held.length > 0 ? { id: randomId(), text: held.map((message) => message.text).join("\n\n") } : this.state.restoredDraft,
    });
  }

  decide(callId: string, approved: boolean, reason = ""): void {
    this.resolve(callId, approved ? { kind: "approved" } : { kind: "rejected", reason });
  }

  answer(callId: string, answers: Answer[]): void {
    this.resolve(callId, { kind: "answered", answers });
  }

  private resolve(callId: string, decision: Decision): void {
    const resolve = this.waiters.get(callId);
    if (!resolve) return;
    this.waiters.delete(callId);
    resolve(decision);
  }

  private async outgoing(text: string, attachments: Attachment[], mentions: Mention[]): Promise<OutgoingMessage> {
    const [context, environment] = await Promise.all([this.env.captureContext().catch(() => UNREADABLE_CONTEXT), this.env.captureEnvironment().catch(() => null)]);
    return { id: randomId(), text, attachments, mentions: presentMentions(text, mentions), context, environment };
  }

  private userInput(message: OutgoingMessage): UserInput {
    return { text: message.text, context: message.context, attachments: renderAttachments(message.attachments), mentions: renderMentions(message.mentions) };
  }

  private async run(start: () => Promise<void>): Promise<void> {
    this.stopRequested = false;
    this.update({ running: true });
    try {
      await start();
      for (let message = this.nextQueued(); message; message = this.nextQueued()) await this.turn(message);
    } finally {
      this.abort = null;
      this.update({ running: false });
    }
  }

  private nextQueued(): OutgoingMessage | null {
    const waiting = [...this.state.pendingNow, ...this.state.queue];
    if (this.stopRequested || this.state.editingQueued !== null || waiting.length === 0) return null;
    this.update({ queue: [], pendingNow: [] });
    return combine(waiting);
  }

  private applied(): AppliedState {
    const session = this.state.session!;
    return { instructions: session.appliedInstructions, environment: session.appliedEnvironment, skills: session.appliedSkills ?? null };
  }

  private async ensureSession(message: OutgoingMessage): Promise<void> {
    if (this.state.session) return;
    const projectId = await this.env.projectId();
    const now = Date.now();
    const preferences = this.env.preferences();
    const instructions = this.env.instructions();
    const tools = this.toolSpecs();
    const session: SessionRecord = {
      id: randomId(),
      projectId,
      title: message.text.split("\n")[0]!.slice(0, 60) || "…",
      createdAt: now,
      updatedAt: now,
      providerId: provider.id,
      model: preferences.model,
      effort: preferences.effort,
      systemPrompt: this.systemPrompt(),
      tools,
      baseInstructions: instructions,
      appliedInstructions: instructions,
      baseEnvironment: message.environment,
      appliedEnvironment: message.environment,
      appliedSkills: this.skillsSection(tools),
      history: [],
      transcript: [],
      contextTokens: 0,
    };
    this.update({ session });
  }

  private async turn(message: OutgoingMessage): Promise<void> {
    await this.ensureSession(message);
    const historyStart = this.state.session!.history.length;
    const before = this.applied();
    this.pushUser(message);
    this.mutate((current) => {
      current.history.push(provider.userMessage(this.userInput(message)));
      const instructions = this.env.instructions();
      if (instructions !== current.appliedInstructions) {
        current.history.push(provider.instructionsUpdate(instructions ?? "There are no standing instructions now."));
        current.appliedInstructions = instructions;
      }
      const environment = message.environment;
      const changed = environment ? changedKeys(environment, current.appliedEnvironment) : [];
      if (environment && changed.length > 0) {
        current.history.push(provider.environmentUpdate(renderEnvironment(environment, changed)));
        current.appliedEnvironment = environment;
      }
      // Sessions saved before skills were tracked have no applied value, so they receive the list once.
      const skills = this.skillsSection(current.tools);
      if (skills !== (current.appliedSkills ?? null)) {
        current.history.push(provider.skillsUpdate(skills ?? "No skills are installed now."));
        current.appliedSkills = skills;
      }
    });
    const anchor: UserAnchor = { historyStart, historyEnd: this.state.session!.history.length, before, after: this.applied() };
    this.patchItem(message.id, (item) => (item.kind === "user" ? { ...item, anchor } : item));
    this.persist();
    await this.loop();
  }

  private async loop(): Promise<void> {
    for (;;) {
      const apiKey = this.env.apiKey();
      if (!apiKey) {
        this.notice("error", "notice.noKey");
        return;
      }
      const preferences = this.env.preferences();
      const model = this.env.model(preferences.model);
      if (!model) {
        this.notice("error", "notice.noModel");
        return;
      }
      this.mutate((current) => {
        current.model = model.id;
        current.effort = preferences.effort;
      });
      this.abort = new AbortController();
      this.blockItems.clear();
      const session = this.state.session!;
      let outcome: TurnOutcome;
      try {
        outcome = await provider.runTurn(
          {
            apiKey,
            model,
            effort: effectiveEffort(model, preferences.effort),
            compactionTrigger: compactionTrigger(model, preferences.compactionRatio),
            system: session.systemPrompt,
            environment: this.requestEnvironment(session.baseEnvironment),
            instructions: session.baseInstructions,
            history: session.history,
            tools: session.tools,
            signal: this.abort.signal,
          },
          this.onEvent,
        );
      } catch (error) {
        this.endThinking();
        this.dropPreparingTools();
        this.reportFailure(error);
        this.persist();
        return;
      }
      this.endThinking();
      this.mutate((current) => {
        current.contextTokens = outcome.contextTokens;
      });

      if (outcome.stop === "refusal") {
        this.discardTurn("notice.refusal", { category: outcome.refusalCategory ?? "unspecified" });
        return;
      }
      if (outcome.stop === "max_tokens" && outcome.toolCalls.length > 0) {
        this.discardTurn("notice.maxTokens");
        return;
      }
      this.mutate((current) => current.history.push(outcome.entry));
      if (outcome.stop === "pause") continue;
      this.settleServerCalls();
      if (outcome.stop !== "tool_use") {
        if (outcome.stop === "max_tokens") this.notice("error", "notice.maxTokens");
        this.persist();
        return;
      }

      const results = await this.runTools(outcome.toolCalls);
      const followUps = this.state.editingQueued === null ? this.state.pendingNow : [];
      const followUp = followUps.length > 0 ? combine(followUps) : null;
      if (followUp) {
        this.update({ pendingNow: [] });
        this.pushUser(followUp);
      }
      this.mutate((current) => current.history.push(provider.toolResults(results, followUp ? this.userInput(followUp) : null)));
      if (this.stopRequested) this.notice("info", "notice.stopped");
      this.persist();
      if (this.stopRequested) return;
    }
  }

  private discardTurn(key: MessageKey, vars?: Record<string, string>): void {
    this.dropPreparingTools();
    this.notice("error", key, vars);
    this.persist();
  }

  private async runTools(calls: ToolCall[]): Promise<ToolResultInput[]> {
    const results: ToolResultInput[] = [];
    for (const call of calls) results.push({ callId: call.id, ...(await this.runCall(call)) });
    return results;
  }

  private async runCall(call: ToolCall): Promise<ToolOutcome> {
    const tool = this.env.tools().find((entry) => entry.name === call.name);
    const itemId = this.toolItemFor(call);
    if (!tool) {
      this.patchTool(itemId, { status: "failed", summary: call.name });
      return jsonError({ code: "unknown_tool", message: `There is no tool named ${call.name}.` });
    }
    let { input } = call;
    let approvalSummary: string | undefined;
    if (tool.access === "write" && tool.connector === undefined) {
      const { summary, ...args } = input;
      approvalSummary = typeof summary === "string" ? summary.trim() || undefined : undefined;
      input = args;
    }
    const described = await this.env.describeTool(call.name, call.input).catch(() => ({ summary: call.name, changes: [] as string[] }));
    this.patchTool(itemId, { access: tool.access, connector: tool.connector, input, summary: described.summary, approvalSummary, changes: described.changes });
    if (this.stopRequested) return this.interrupt(itemId);

    if (tool.access === "interaction") {
      this.patchTool(itemId, { status: "awaiting_answer", questions: readQuestions(call.input) });
      const decision = await this.waitFor(call.id);
      if (decision.kind !== "answered") return this.interrupt(itemId);
      this.patchTool(itemId, { status: "done", answers: decision.answers });
      return jsonResult({ answers: decision.answers });
    }

    if (tool.access === "write" && this.env.preferences().permissionMode === "ask") {
      this.patchTool(itemId, { status: "awaiting_approval" });
      const decision = await this.waitFor(call.id);
      if (decision.kind === "interrupted") return this.interrupt(itemId);
      if (decision.kind === "rejected") {
        this.patchTool(itemId, { status: "rejected", rejection: decision.reason || null });
        return jsonError({ rejected: "The person rejected this change. Nothing was applied.", ...(decision.reason ? { reason: decision.reason } : {}) });
      }
    }

    this.patchTool(itemId, { status: "running" });
    let outcome: ToolOutcome;
    try {
      outcome = await this.env.runTool(call.name, input);
      if (tool.stage && !outcome.isError) outcome = await this.env.runStage(tool.stage, input, outcome);
    } catch (error) {
      outcome = jsonError({ code: "host_error", message: errorMessage(error) });
    }
    this.patchTool(itemId, { status: outcome.isError ? "failed" : "done", output: textOf(outcome), image: imageOf(outcome) });
    return outcome;
  }

  private interrupt(itemId: string): ToolOutcome {
    this.patchTool(itemId, { status: "interrupted" });
    return jsonError({ interrupted: INTERRUPTED });
  }

  private waitFor(callId: string): Promise<Decision> {
    return new Promise((resolve) => this.waiters.set(callId, resolve));
  }

  private onEvent = (event: TurnEvent): void => {
    switch (event.type) {
      case "thinking_start":
        this.openItem(event.block, { kind: "thinking", id: randomId(), text: "", startedAt: Date.now(), endedAt: null });
        break;
      case "text_start":
        this.openItem(event.block, { kind: "text", id: randomId(), text: "" });
        break;
      case "thinking_delta":
      case "text_delta": {
        const id = this.blockItems.get(event.block);
        if (id) this.patchItem(id, (item) => (item.kind === "thinking" || item.kind === "text" ? { ...item, text: item.text + event.text } : item), true);
        break;
      }
      case "tool_call":
        this.openItem(event.block, this.newToolItem(event.id, event.name));
        break;
      case "server_tool_call":
        this.serverCalls.add(event.id);
        this.openItem(event.block, this.newToolItem(event.id, event.name));
        break;
      case "server_tool_input":
        this.describeServerTool(event.id, event.input);
        break;
      case "server_tool_result": {
        const item = this.toolItem(event.id);
        if (item) this.patchTool(item.id, { status: event.failed ? "failed" : "done", output: event.output });
        this.serverCalls.delete(event.id);
        break;
      }
      case "fallback":
        this.notice("info", "notice.fallback", { from: event.from, to: event.to });
        break;
      case "compaction":
        this.notice("info", "notice.compacted");
        break;
    }
  };

  private newToolItem(callId: string, name: string): ToolItem {
    return {
      kind: "tool",
      id: randomId(),
      callId,
      name,
      access: "read",
      status: "preparing",
      summary: name,
      changes: [],
      input: {},
      output: null,
      image: null,
      rejection: null,
      questions: null,
      answers: null,
    };
  }

  private settleServerCalls(): void {
    for (const callId of this.serverCalls) {
      const item = this.toolItem(callId);
      if (item) this.patchTool(item.id, { status: "done" });
    }
    this.serverCalls.clear();
  }

  private toolItem(callId: string): ToolItem | undefined {
    return this.state.session?.transcript.find((item): item is ToolItem => item.kind === "tool" && item.callId === callId);
  }

  private describeServerTool(callId: string, input: Record<string, unknown>): void {
    const item = this.toolItem(callId);
    if (!item) return;
    this.patchTool(item.id, { input });
    void this.env
      .describeTool(item.name, input)
      .catch(() => ({ summary: item.name }))
      .then(({ summary }) => this.patchTool(item.id, { summary }));
  }

  private toolItemFor(call: ToolCall): string {
    const existing = this.toolItem(call.id);
    if (existing) return existing.id;
    const item = this.newToolItem(call.id, call.name);
    this.mutate((session) => session.transcript.push(item));
    return item.id;
  }

  private openItem(block: number, item: TranscriptItem): void {
    this.endThinking();
    this.blockItems.set(block, item.id);
    this.mutate((session) => session.transcript.push(item));
    if (item.kind === "thinking") this.activeThinking = item.id;
  }

  private endThinking(): void {
    const id = this.activeThinking;
    this.activeThinking = null;
    if (id) this.patchItem(id, (item) => (item.kind === "thinking" && item.endedAt === null ? { ...item, endedAt: Date.now() } : item));
  }

  private dropPreparingTools(): void {
    this.serverCalls.clear();
    this.mutate((session) => {
      session.transcript = session.transcript.filter((item) => !(item.kind === "tool" && item.status === "preparing"));
    });
  }

  private pushUser(message: OutgoingMessage): void {
    this.mutate((session) => session.transcript.push({ kind: "user", id: message.id, text: message.text, attachments: message.attachments, mentions: message.mentions }));
  }

  private notice(tone: "info" | "error", key: MessageKey, vars: Record<string, string> = {}): void {
    this.mutate((session) => session.transcript.push({ kind: "notice", id: randomId(), tone, key, vars }));
  }

  private reportFailure(error: unknown): void {
    if (!(error instanceof ProviderError)) {
      this.notice("error", "notice.error", { message: errorMessage(error) });
      return;
    }
    const key = FAILURE_NOTICES[error.kind];
    if (key) this.notice(error.kind === "aborted" ? "info" : "error", key);
    else this.notice("error", "notice.error", { message: error.message });
  }

  private patchTool(id: string, patch: Partial<Omit<ToolItem, "kind" | "id">>): void {
    this.patchItem(id, (item) => (item.kind === "tool" ? { ...item, ...patch } : item));
  }

  private patchItem(id: string, change: (item: TranscriptItem) => TranscriptItem, deferred = false): void {
    const session = this.state.session;
    if (!session) return;
    const index = session.transcript.findIndex((item) => item.id === id);
    if (index < 0) return;
    const transcript = session.transcript.slice();
    transcript[index] = change(transcript[index]!);
    this.state = { ...this.state, session: { ...session, transcript } };
    if (deferred) this.scheduleEmit();
    else this.emit();
  }

  private mutate(change: (session: SessionRecord) => void): void {
    const session = this.state.session;
    if (!session) return;
    const next: SessionRecord = { ...session, history: session.history.slice(), transcript: session.transcript.slice(), updatedAt: Date.now() };
    change(next);
    this.state = { ...this.state, session: next };
    this.emit();
  }

  private persist(): void {
    const session = this.state.session;
    if (!session || session.history.length === 0) return;
    this.saving = this.saving
      .then(() => this.env.saveSession(session))
      .catch((error: unknown) => this.notice("error", "notice.saveFailed", { message: errorMessage(error) }));
  }

  private update(patch: Partial<AgentState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private scheduleEmit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    setTimeout(() => {
      this.emitScheduled = false;
      this.emit();
    }, 33);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
