import { Agent } from "../agent/agent";
import type { Attachment, Mention } from "../agent/transcript";
import { resolveLanguage, translator, type Language } from "../i18n";
import { provider } from "../providers";
import { ProviderError, type ContextBreakdown, type ModelOption } from "../providers/provider";
import type { ConnectorStatus, ConnectorSync, HostTheme, HostTool, SessionSearchResult, SkillInfo, SkillPreview, MemoryFile, MentionItem, ProjectInfo, SessionSummary, StorageCheck } from "../shared/protocol";
import { DEFAULT_SETTINGS, selectedModel, type ConnectorConfig, type PermissionMode, type Settings } from "../shared/settings";
import { randomId } from "../util/id";
import { callHost, onHostEvent } from "./host";
import type { Platform } from "./shortcuts";
import { runStage } from "./stages";
import { errorMessage } from "../util/error";

export type View = "chat" | "settings";

export type SettingsTab = "general" | "agent" | "connectors" | "skills" | "personal" | "account" | "about";

export type PanelDialog = "key" | "context" | "doctor" | "memory" | "bypass";

export interface Diagnosis {
  keyTail: string | null;
  models: { count: number } | { error: string } | null;
  selectedModel: string | null;
  project: string;
  storage: StorageCheck;
}

export interface AppState {
  ready: boolean;
  version: string;
  platform: Platform;
  models: ModelOption[];
  settings: Settings;
  apiKeyTail: string | null;
  onboarding: boolean;
  language: Language;
  project: ProjectInfo;
  sessions: SessionSummary[];
  view: View;
  settingsTab: SettingsTab;
  drawerOpen: boolean;
  dialog: PanelDialog | null;
  error: string | null;
  contextParts: ContextBreakdown | null;
  contextError: string | null;
  connectors: ConnectorStatus[];
  skills: SkillInfo[];
}

const THEME_VARIABLES: Record<keyof HostTheme, string> = {
  background: "--host-bg",
  text: "--host-text",
  textSecondary: "--host-text-secondary",
  border: "--host-border",
  accent: "--host-accent",
  accentHover: "--host-accent-hover",
};

function applyTheme(theme: HostTheme): void {
  if (!theme.background || !theme.text || theme.background === theme.text) return;
  const root = document.documentElement;
  for (const [key, variable] of Object.entries(THEME_VARIABLES) as Array<[keyof HostTheme, string]>) {
    if (theme[key]) root.style.setProperty(variable, theme[key]);
  }
}

const CONTEXT_SETTINGS: ReadonlyArray<keyof Settings> = ["model", "globalInstructions", "memoryEnabled", "sessionReference", "webAccess", "rendering", "scriptExecution", "disabledSkills"];

export function isReadOnlySession(session: { projectId: string } | null, project: ProjectInfo): boolean {
  return session !== null && session.projectId !== project.id;
}

function keyTail(key: string | null): string | null {
  return key ? key.slice(-4) : null;
}

function renderInstructions(text: string): string | null {
  return text.trim() ? `<instructions>\n${text.trim()}\n</instructions>` : null;
}

export class Controller {
  readonly agent: Agent;
  private apiKey: string | null = null;
  private tools: HostTool[] = [];
  private connectorTools: HostTool[] = [];
  private connectorRequest = 0;
  private locale = "en";
  private state: AppState = {
    ready: false,
    version: "",
    platform: "darwin",
    models: [],
    settings: DEFAULT_SETTINGS,
    apiKeyTail: null,
    onboarding: false,
    language: "en",
    project: { id: null, name: "", saved: false },
    sessions: [],
    view: "chat",
    settingsTab: "general",
    drawerOpen: false,
    dialog: null,
    error: null,
    contextParts: null,
    contextError: null,
    connectors: [],
    skills: [],
  };
  private readonly listeners = new Set<() => void>();
  private contextRequest = 0;

  constructor() {
    this.agent = new Agent({
      apiKey: () => this.apiKey,
      preferences: () => this.state.settings,
      model: (id) => this.state.models.find((option) => option.id === id) ?? null,
      instructions: () => renderInstructions(this.state.settings.globalInstructions),
      tools: () => [...this.tools, ...this.connectorTools],
      skills: () => this.enabledSkills(),
      projectId: async () => {
        const id = await callHost("ensureProjectId");
        this.update({ project: { ...this.state.project, id } });
        return id;
      },
      captureContext: () => callHost("captureContext"),
      captureEnvironment: () => callHost("captureEnvironment"),
      describeTool: (name, input) => callHost("describeTool", { name, input, language: this.state.language }),
      runTool: async (name, input) => {
        const outcome = await callHost("runTool", { name, input });
        if (name === "write_skill" && !outcome.isError) await this.refreshSkills();
        return outcome;
      },
      runStage,
      saveSession: (session) => callHost("saveSession", session),
    });
    onHostEvent((event) => {
      if (event.name !== "panel_shown") return;
      void this.refreshProject();
      void this.refreshTheme();
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): AppState => this.state;

  async init(): Promise<void> {
    try {
      const hello = await callHost("hello");
      applyTheme(hello.theme);
      this.tools = hello.tools;
      this.locale = hello.locale;
      const settings = await callHost("loadSettings");
      this.apiKey = await callHost("loadApiKey");
      this.update({ version: hello.version, platform: hello.platform, settings, apiKeyTail: keyTail(this.apiKey), language: resolveLanguage(settings.language, this.locale), ready: true });
      if (settings.theme !== "system") await this.refreshTheme();
      void this.refreshConnectors();
      void this.refreshSkills();
      await this.refreshProject();
      await this.loadModels();
    } catch (error) {
      this.update({ ready: true, error: errorMessage(error) });
    }
  }

  async loadModels(): Promise<void> {
    if (!this.apiKey) {
      this.update({ models: [] });
      return;
    }
    try {
      const models = await provider.listModels(this.apiKey);
      this.update({ models, error: null });
      if (!selectedModel(models, this.state.settings) && models[0]) await this.updateSettings({ model: models[0].id });
      else void this.refreshContext();
    } catch (error) {
      this.update({ models: [], error: errorMessage(error) });
    }
  }

  async deleteSession(summary: SessionSummary): Promise<void> {
    if (this.agent.getState().session?.id === summary.id) {
      if (this.agent.getState().running) return;
      this.agent.openSession(null);
    }
    await callHost("deleteSession", { projectId: summary.projectId, id: summary.id });
    this.update({ sessions: await callHost("listSessions") });
  }

  searchSessions(query: string): Promise<SessionSearchResult[]> {
    return callHost("searchSessions", query);
  }

  async deleteProjectSessions(projectId: string): Promise<void> {
    const current = this.agent.getState().session;
    if (current?.projectId === projectId) {
      if (this.agent.getState().running) return;
      this.agent.openSession(null);
    }
    await callHost("deleteProjectSessions", projectId);
    this.update({ sessions: await callHost("listSessions") });
  }

  async refreshProject(): Promise<void> {
    const project = await callHost("readProject");
    const switched = project.id !== this.state.project.id || project.name !== this.state.project.name;
    const { session, running } = this.agent.getState();
    if (switched && isReadOnlySession(session, project) && !running) this.agent.openSession(null);
    this.update({ project, sessions: await callHost("listSessions") });
  }

  async setProjectCollapsed(projectId: string, collapsed: boolean): Promise<void> {
    const others = this.state.settings.collapsedProjects.filter((entry) => entry !== projectId);
    await this.updateSettings({ collapsedProjects: collapsed ? [...others, projectId] : others });
  }

  async refreshTheme(): Promise<void> {
    applyTheme(await callHost("theme", this.state.settings.theme));
  }

  async refreshContext(): Promise<void> {
    const model = selectedModel(this.state.models, this.state.settings);
    const apiKey = this.apiKey;
    const request = ++this.contextRequest;
    if (!apiKey || !model) {
      this.update({ contextParts: null, contextError: null });
      return;
    }
    try {
      const parts = await provider.measureContext({ apiKey, model, ...(await this.agent.promptParts()) });
      if (request === this.contextRequest) this.update({ contextParts: parts, contextError: null });
    } catch (error) {
      if (request === this.contextRequest) this.update({ contextError: errorMessage(error) });
    }
  }

  async openUrl(url: string): Promise<void> {
    try {
      await callHost("openUrl", url);
    } catch (error) {
      this.update({ error: errorMessage(error) });
    }
  }

  async diagnose(): Promise<Diagnosis> {
    const apiKey = this.apiKey;
    let models: Diagnosis["models"] = null;
    if (apiKey) {
      try {
        models = { count: (await provider.listModels(apiKey)).length };
      } catch (error) {
        models = { error: errorMessage(error) };
      }
    }
    const selected = selectedModel(this.state.models, this.state.settings);
    const [project, storage] = await Promise.all([callHost("readProject"), callHost("checkStorage")]);
    return { keyTail: this.state.apiKeyTail, models, selectedModel: selected?.label ?? null, project: project.name, storage };
  }

  listMentionables(query: string): Promise<MentionItem[]> {
    return callHost("listMentionables", query);
  }

  async send(text: string, attachments: Attachment[], now: boolean, mentions: Mention[] = []): Promise<void> {
    if (!this.agent.getState().running) await this.refreshProject();
    if (isReadOnlySession(this.agent.getState().session, this.state.project)) return;
    if (now) await this.agent.sendNow(text, attachments, mentions);
    else await this.agent.send(text, attachments, mentions);
  }

  listMemory(): Promise<MemoryFile[]> {
    return callHost("listMemory");
  }

  readMemory(path: string): Promise<string> {
    return callHost("readMemory", path);
  }

  saveMemory(path: string, text: string): Promise<void> {
    return callHost("saveMemory", { path, text });
  }

  deleteMemory(path: string): Promise<void> {
    return callHost("deleteMemory", path);
  }

  pickFiles(): Promise<Attachment[]> {
    return callHost("pickFiles");
  }

  attachPaths(paths: string[]): Promise<Attachment[]> {
    return callHost("attachPaths", paths);
  }

  newChat(): void {
    this.agent.openSession(null);
    this.update({ drawerOpen: false, view: "chat" });
    void this.refreshContext();
  }

  async openSession(summary: SessionSummary): Promise<void> {
    const session = await callHost("loadSession", { projectId: summary.projectId, id: summary.id });
    if (session) this.agent.openSession(session);
    this.update({ drawerOpen: false, view: "chat" });
    void this.refreshContext();
  }

  async setDrawer(open: boolean): Promise<void> {
    this.update({ drawerOpen: open });
    if (open) await this.refreshProject();
  }

  finishOnboarding(): void {
    this.update({ onboarding: false });
  }

  setDialog(dialog: PanelDialog | null): void {
    this.update({ dialog, drawerOpen: false });
  }

  setPermissionMode(mode: PermissionMode): void {
    if (mode === "bypass" && this.state.settings.permissionMode !== "bypass") this.setDialog("bypass");
    else void this.updateSettings({ permissionMode: mode });
  }

  setView(view: View, settingsTab: SettingsTab = "general"): void {
    this.update({ view, settingsTab, drawerOpen: false });
  }

  enabledSkills(): SkillInfo[] {
    return this.state.skills.filter((skill) => !this.state.settings.disabledSkills.includes(skill.name));
  }

  async updateSettings(patch: Partial<Settings>): Promise<void> {
    const settings = { ...this.state.settings, ...patch };
    this.update({ settings, language: resolveLanguage(settings.language, this.locale) });
    if (CONTEXT_SETTINGS.some((key) => patch[key] !== undefined)) void this.refreshContext();
    if (patch.theme !== undefined) void this.refreshTheme();
    if (patch.connectors !== undefined) void this.refreshConnectors();
    await callHost("saveSettings", settings);
  }

  async refreshConnectors(): Promise<void> {
    const request = ++this.connectorRequest;
    let sync: ConnectorSync;
    try {
      sync = await callHost("syncConnectors", this.state.settings.connectors);
    } catch (error) {
      this.update({ error: errorMessage(error) });
      return;
    }
    if (request !== this.connectorRequest) return;
    this.connectorTools = sync.tools;
    this.update({ connectors: sync.statuses });
    void this.refreshContext();
  }

  async refreshSkills(): Promise<void> {
    try {
      this.update({ skills: await callHost("listSkills") });
      void this.refreshContext();
    } catch (error) {
      this.update({ error: errorMessage(error) });
    }
  }

  previewSkill(): Promise<SkillPreview | null> {
    return callHost("previewSkillArchive");
  }

  async installSkill(): Promise<void> {
    await callHost("installSkill");
    await this.refreshSkills();
  }

  discardSkill(): Promise<void> {
    return callHost("discardSkill");
  }

  exportSkill(name: string): Promise<boolean> {
    return callHost("exportSkill", name);
  }

  async deleteSkill(name: string): Promise<void> {
    await callHost("deleteSkill", name);
    await this.updateSettings({ disabledSkills: this.state.settings.disabledSkills.filter((entry) => entry !== name) });
    await this.refreshSkills();
  }

  async setSkillEnabled(name: string, enabled: boolean): Promise<void> {
    const others = this.state.settings.disabledSkills.filter((entry) => entry !== name);
    await this.updateSettings({ disabledSkills: enabled ? others : [...others, name] });
  }

  async addConnector(name: string, url: string, token: string): Promise<void> {
    const connector: ConnectorConfig = { id: randomId(), name, url, enabled: true };
    if (token) await callHost("saveConnectorToken", { id: connector.id, token });
    await this.updateSettings({ connectors: [...this.state.settings.connectors, connector] });
  }

  async setConnectorEnabled(id: string, enabled: boolean): Promise<void> {
    await this.updateSettings({ connectors: this.state.settings.connectors.map((entry) => (entry.id === id ? { ...entry, enabled } : entry)) });
  }

  async removeConnector(id: string): Promise<void> {
    await callHost("saveConnectorToken", { id, token: null });
    await this.updateSettings({ connectors: this.state.settings.connectors.filter((entry) => entry.id !== id) });
  }

  async saveVerifiedApiKey(key: string): Promise<string | null> {
    const t = translator(this.state.language);
    try {
      await provider.listModels(key);
    } catch (error) {
      if (error instanceof ProviderError && error.kind === "auth") return t("ui.key.invalid");
      if (error instanceof ProviderError && error.kind === "network") return t("ui.key.network");
      return errorMessage(error);
    }
    await this.setApiKey(key);
    return null;
  }

  async setApiKey(key: string | null): Promise<void> {
    if (key) await callHost("saveApiKey", key);
    else await callHost("removeApiKey");
    this.apiKey = key;
    this.update({ apiKeyTail: keyTail(key), onboarding: key !== null && this.state.apiKeyTail === null });
    await this.loadModels();
  }

  private update(patch: Partial<AppState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}
