import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { LANGUAGE_NAMES, type LanguageSetting, type MessageKey } from "../../i18n";
import { COMPACTION_RATIOS, type ActivityDisplay, type ConnectorConfig, type SendKey, type TextSize, type ThemeSetting } from "../../shared/settings";
import { ratioLabel } from "../commands";
import { shortcutLabel } from "../shortcuts";
import { ConfirmDialog, Dialog } from "./Dialog";
import { ActionMenu, Dropdown } from "./Dropdown";
import { Field } from "./Field";
import { Icon, type IconName } from "./icons";
import { MemoryList } from "./MemoryList";
import { Pressable } from "./Pressable";
import type { SkillInfo, SkillPreview } from "../../shared/protocol";
import { useAppState, useController, useT } from "./store";
import { errorMessage } from "../../util/error";
import type { SettingsTab } from "../controller";

const INSTRUCTIONS_LIMIT = 5000;

const TABS: Array<{ id: SettingsTab; label: MessageKey; icon: IconName }> = [
  { id: "general", label: "ui.settings.tab.general", icon: "sliders" },
  { id: "agent", label: "ui.settings.tab.agent", icon: "bot" },
  { id: "connectors", label: "ui.settings.tab.connectors", icon: "plug" },
  { id: "skills", label: "ui.settings.tab.skills", icon: "book" },
  { id: "personal", label: "ui.settings.tab.personal", icon: "user" },
  { id: "account", label: "ui.settings.tab.account", icon: "key" },
  { id: "about", label: "ui.settings.tab.about", icon: "info" },
];

function Section({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section">
      <div className="settings-section-title">{title}</div>
      {children}
    </section>
  );
}

function Row({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="settings-row">
      <span className="settings-row-text">
        <span className="settings-row-label">{label}</span>
        {description && <span className="settings-row-description">{description}</span>}
      </span>
      {children}
    </div>
  );
}

export function Toggle({ on, label, onChange }: { on: boolean; label: string; onChange: (on: boolean) => void }) {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    onChange(!on);
  };
  return (
    <div role="switch" aria-checked={on} aria-label={label} tabIndex={0} className={`toggle${on ? " is-on" : ""}`} onClick={() => onChange(!on)} onKeyDown={onKeyDown}>
      <span className="toggle-knob" />
    </div>
  );
}

function ApiKeyRow() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  return (
    <Row label={t("ui.settings.apiKey")}>
      <span className="settings-row-value mono">sk-ant-…{app.apiKeyTail}</span>
      <Pressable className="button" onPress={() => controller.setDialog("key")}>{t("ui.settings.change")}</Pressable>
    </Row>
  );
}

function GeneralTab() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const languages: Array<{ value: LanguageSetting; label: string }> = [
    { value: "system", label: t("ui.language.system") },
    ...Object.entries(LANGUAGE_NAMES).map(([value, label]) => ({ value: value as LanguageSetting, label })),
  ];
  return (
    <>
      <Section title={t("ui.settings.section.display")}>
        <Row label={t("ui.settings.language")} description={t("ui.settings.languageDescription")}>
          <Dropdown placement="down" className="settings-dropdown" value={app.settings.language} options={languages} onChange={(value) => void controller.updateSettings({ language: value })} />
        </Row>
        <Row label={t("ui.settings.theme")} description={t("ui.settings.themeDescription")}>
          <Dropdown<ThemeSetting>
            placement="down"
            className="settings-dropdown"
            value={app.settings.theme}
            options={[
              { value: "system", label: t("ui.theme.system") },
              { value: "light", label: t("ui.theme.light") },
              { value: "dark", label: t("ui.theme.dark") },
            ]}
            onChange={(value) => void controller.updateSettings({ theme: value })}
          />
        </Row>
        <Row label={t("ui.settings.textSize")} description={t("ui.settings.textSizeDescription")}>
          <Dropdown<TextSize>
            placement="down"
            className="settings-dropdown"
            value={app.settings.textSize}
            options={[
                { value: "default", label: t("ui.textSize.default") },
              { value: "large", label: t("ui.textSize.large") },
            ]}
            onChange={(value) => void controller.updateSettings({ textSize: value })}
          />
        </Row>
      </Section>
      <Section title={t("ui.settings.section.input")}>
        <Row label={t("ui.settings.sendKey")} description={t("ui.settings.sendKeyDescription")}>
          <Dropdown<SendKey>
            placement="down"
            className="settings-dropdown"
            value={app.settings.sendKey}
            options={[
              { value: "enter", label: shortcutLabel(app.platform, ["enter"]) },
              { value: "modEnter", label: shortcutLabel(app.platform, ["mod", "enter"]) },
            ]}
            onChange={(value) => void controller.updateSettings({ sendKey: value })}
          />
        </Row>
      </Section>
    </>
  );
}

type RiskySetting = "webAccess" | "scriptExecution";

const RISK_WARNINGS: Record<RiskySetting, { title: MessageKey; body: MessageKey }> = {
  webAccess: { title: "ui.settings.webAccessWarningTitle", body: "ui.settings.webAccessWarning" },
  scriptExecution: { title: "ui.settings.scriptExecutionWarningTitle", body: "ui.settings.scriptExecutionWarning" },
};

function AgentTab() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [pending, setPending] = useState<RiskySetting | null>(null);
  const toggleRisky = (key: RiskySetting, on: boolean) => {
    if (on) setPending(key);
    else void controller.updateSettings({ [key]: false });
  };
  const warning = pending ? RISK_WARNINGS[pending] : null;
  return (
    <>
      <Section title={t("ui.settings.section.conversation")}>
        <Row label={t("ui.settings.autocompact")} description={t("ui.settings.autocompactDescription")}>
          <Dropdown
            placement="down"
            className="settings-dropdown"
            value={String(app.settings.compactionRatio)}
            options={COMPACTION_RATIOS.map((ratio) => ({ value: String(ratio), label: ratioLabel(ratio) }))}
            onChange={(value) => void controller.updateSettings({ compactionRatio: Number(value) })}
          />
        </Row>
        <Row label={t("ui.settings.activity")} description={t("ui.settings.activityDescription")}>
          <Dropdown<ActivityDisplay>
            placement="down"
            className="settings-dropdown"
            value={app.settings.activityDisplay}
            options={[
              { value: "compact", label: t("ui.activity.compact") },
              { value: "detailed", label: t("ui.activity.detailed") },
            ]}
            onChange={(value) => void controller.updateSettings({ activityDisplay: value })}
          />
        </Row>
      </Section>
      <Section title={t("ui.settings.section.tools")}>
        <Row label={t("ui.settings.sessionReference")} description={t("ui.settings.sessionReferenceDescription")}>
          <Toggle on={app.settings.sessionReference} label={t("ui.settings.sessionReference")} onChange={(on) => void controller.updateSettings({ sessionReference: on })} />
        </Row>
        <Row label={t("ui.settings.webAccess")} description={t("ui.settings.webAccessDescription")}>
          <Toggle on={app.settings.webAccess} label={t("ui.settings.webAccess")} onChange={(on) => toggleRisky("webAccess", on)} />
        </Row>
        <Row label={t("ui.settings.rendering")} description={t("ui.settings.renderingDescription")}>
          <Toggle on={app.settings.rendering} label={t("ui.settings.rendering")} onChange={(on) => void controller.updateSettings({ rendering: on })} />
        </Row>
        <Row label={t("ui.settings.scriptExecution")} description={t("ui.settings.scriptExecutionDescription")}>
          <Toggle on={app.settings.scriptExecution} label={t("ui.settings.scriptExecution")} onChange={(on) => toggleRisky("scriptExecution", on)} />
        </Row>
      </Section>
      <ConfirmDialog
        subject={warning ? t(warning.body) : null}
        title={warning ? t(warning.title) : ""}
        confirmLabel={t("ui.settings.enable")}
        onConfirm={() => {
          if (pending) void controller.updateSettings({ [pending]: true });
          setPending(null);
        }}
        onClose={() => setPending(null)}
      />
    </>
  );
}

function PersonalTab({ onOpenMemory }: { onOpenMemory: () => void }) {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [text, setText] = useState(app.settings.globalInstructions);
  const [saved, setSaved] = useState(false);
  const length = Array.from(text).length;
  const over = length > INSTRUCTIONS_LIMIT;
  const save = () => {
    if (over || text === app.settings.globalInstructions) return;
    void controller.updateSettings({ globalInstructions: text }).then(() => {
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    });
  };
  return (
    <>
      <Section title={t("ui.settings.section.instructions")}>
        <div className="settings-row settings-row-stack">
          <span className="settings-row-text">
            <span className="settings-row-label">{t("ui.settings.globalInstructions")}</span>
            <span className="settings-row-description">{t("ui.settings.globalInstructionsDescription")}</span>
          </span>
          <div className="settings-editor-box">
            <Field multiline className="field settings-editor" value={text} onChange={setText} onBlur={save} />
            <span className={`settings-editor-count${over ? " is-over" : ""}`}>
              {length.toLocaleString()} / {INSTRUCTIONS_LIMIT.toLocaleString()}
            </span>
          </div>
          {saved && <div className="small ok">{t("ui.settings.saved")}</div>}
        </div>
      </Section>
      <Section title={t("ui.settings.section.memory")}>
        <Row label={t("ui.settings.memory")} description={t("ui.settings.memoryDescription")}>
          <Toggle on={app.settings.memoryEnabled} label={t("ui.settings.memory")} onChange={(on) => void controller.updateSettings({ memoryEnabled: on })} />
        </Row>
        {app.settings.memoryEnabled && (
          <Row label={t("ui.settings.memoryManage")} description={t("ui.settings.memoryManageDescription")}>
            <Pressable className="button" onPress={onOpenMemory}>{t("ui.settings.open")}</Pressable>
          </Row>
        )}
      </Section>
    </>
  );
}

const REPOSITORY_URL = "https://github.com/EXPRESSIVE-AE/EXPRESSIVE";

const CONTRIBUTORS = ["BackGwa"];

const OPEN_SOURCE: Array<{ name: string; license: string }> = [
  { name: "Anthropic TypeScript SDK", license: "Apache-2.0" },
  { name: "React", license: "MIT" },
  { name: "React DOM", license: "MIT" },
  { name: "react-markdown", license: "MIT" },
  { name: "remark-gfm", license: "MIT" },
  { name: "Lucide", license: "ISC" },
  { name: "Pretendard", license: "OFL-1.1" },
];

function AddConnectorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const controller = useController();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName("");
    setUrl("");
    setToken("");
    setInvalid(false);
  }, [open]);

  const connect = () => {
    const address = url.trim();
    if (!name.trim() || !/^https?:\/\/\S+$/.test(address)) {
      setInvalid(true);
      return;
    }
    void controller.addConnector(name.trim(), address, token.trim()).then(onClose);
  };
  const changeName = (value: string) => {
    setName(value);
    setInvalid(false);
  };
  const changeUrl = (value: string) => {
    setUrl(value);
    setInvalid(false);
  };
  const connectOnEnter = (event: KeyboardEvent) => {
    if (event.key === "Enter") connect();
  };

  return (
    <Dialog
      open={open}
      title={t("ui.connectors.add")}
      onClose={onClose}
      footer={
        <>
          <Pressable className="button" onPress={onClose}>{t("ui.cancel")}</Pressable>
          <Pressable className="button button-primary" onPress={connect}>{t("ui.connectors.connect")}</Pressable>
        </>
      }
    >
      <div className="connector-form">
        <label className="connector-field">
          <span>{t("ui.connectors.name")}</span>
          <Field className="field" value={name} onChange={changeName} />
        </label>
        <label className="connector-field">
          <span>{t("ui.connectors.url")}</span>
          <Field className="field" value={url} onChange={changeUrl} onKeyDown={connectOnEnter} />
        </label>
        <label className="connector-field">
          <span>{t("ui.connectors.token")}</span>
          <Field password className="field" value={token} onChange={setToken} onKeyDown={(event) => event.key === "Enter" && connect()} />
        </label>
        {invalid && <div className="small danger">{t("ui.connectors.invalid")}</div>}
        <div className="connector-warning">
          <Icon name="alert" size={14} tone="warm" />
          <span>{t("ui.connectors.warning")}</span>
        </div>
      </div>
    </Dialog>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function ConnectorRow({ connector, onRemove }: { connector: ConnectorConfig; onRemove: () => void }) {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [open, setOpen] = useState(false);
  const status = app.connectors.find((entry) => entry.id === connector.id);
  const host = hostOf(connector.url);
  const describeStatus = () => {
    if (!connector.enabled) return host;
    if (status?.error) return null;
    if (status?.connected) return `${host} · ${t("ui.connectors.tools", { count: status.tools.length })}`;
    return t("ui.connectors.connecting");
  };
  const detail = describeStatus();
  return (
    <div className="connector">
      <div className="settings-row">
        <Pressable className="connector-head" onPress={() => setOpen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <span className="settings-row-text">
            <span className="settings-row-label">{connector.name}</span>
            {detail !== null ? (
              <span className="settings-row-description ellipsis">{detail}</span>
            ) : (
              <span className="settings-row-description connector-error ellipsis">
                <Icon name="alert" size={12} tone="danger" />
                <span>{t("ui.connectors.failed")}</span>
              </span>
            )}
          </span>
        </Pressable>
        <Toggle on={connector.enabled} label={connector.name} onChange={(on) => void controller.setConnectorEnabled(connector.id, on)} />
        <ActionMenu label={t("ui.more")} actions={[{ label: t("ui.connectors.remove"), danger: true, onSelect: onRemove }]} />
      </div>
      {open && (
        <div className="connector-detail">
          {status?.error && <div className="connector-error-text">{status.error}</div>}
          {status?.tools.map((tool) => (
            <div key={tool.name} className="connector-tool">
              <span className="ellipsis">{tool.name}</span>
              <span className={tool.readOnly ? "muted" : "warm"}>{t(tool.readOnly ? "ui.connectors.read" : "ui.connectors.approval")}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ConnectorsTab() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<ConnectorConfig | null>(null);
  return (
    <>
      <Section
        title={
          <div className="settings-section-head">
            <span>{t("ui.settings.tab.connectors")}</span>
            <Pressable className="button" onPress={() => setAdding(true)}>
              <Icon name="plus" size={14} />
              <span>{t("ui.connectors.addShort")}</span>
            </Pressable>
          </div>
        }
      >
        {app.settings.connectors.map((connector) => (
          <ConnectorRow key={connector.id} connector={connector} onRemove={() => setRemoving(connector)} />
        ))}
      </Section>
      <AddConnectorDialog open={adding} onClose={() => setAdding(false)} />
      <ConfirmDialog
        subject={removing ? t("ui.connectors.removeConfirm", { name: removing.name }) : null}
        title={t("ui.connectors.remove")}
        confirmLabel={t("ui.remove")}
        onConfirm={() => {
          if (removing) void controller.removeConnector(removing.id);
          setRemoving(null);
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

const FILE_KIND_LABEL = { doc: "ui.skills.doc", script: "ui.skills.script", resource: "ui.skills.resource" } as const;

function scriptCount(skill: SkillInfo): number {
  return skill.files.filter((file) => file.kind === "script").length;
}

function skillDetail(skill: SkillInfo, t: ReturnType<typeof useT>): string {
  const count = scriptCount(skill);
  return count > 0 ? `${skill.description} · ${t("ui.skills.scripts", { count })}` : skill.description;
}

function SkillRow({ skill, onExport, onRemove }: { skill: SkillInfo; onExport: () => void; onRemove: () => void }) {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [open, setOpen] = useState(false);
  const enabled = !app.settings.disabledSkills.includes(skill.name);
  return (
    <div className="connector">
      <div className="settings-row">
        <Pressable className="connector-head" onPress={() => setOpen(!open)}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
          <span className="settings-row-text">
            <span className="settings-row-label">{skill.name}</span>
            <span className="settings-row-description ellipsis">{skillDetail(skill, t)}</span>
          </span>
        </Pressable>
        <Toggle on={enabled} label={skill.name} onChange={(on) => void controller.setSkillEnabled(skill.name, on)} />
        <ActionMenu
          label={t("ui.more")}
          actions={[
            { label: t("ui.skills.export"), onSelect: onExport },
            { label: t("ui.skills.remove"), danger: true, onSelect: onRemove },
          ]}
        />
      </div>
      {open && (
        <div className="connector-detail">
          {skill.files.map((file) => (
            <div key={file.path} className="connector-tool">
              <span className="ellipsis">{file.path}</span>
              <span className={file.kind === "script" ? "warm" : "muted"}>{t(FILE_KIND_LABEL[file.kind])}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function SkillsTab() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const [preview, setPreview] = useState<SkillPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<SkillInfo | null>(null);

  const pick = () => {
    setError(null);
    controller
      .previewSkill()
      .then(setPreview)
      .catch((reason: unknown) => setError(errorMessage(reason)));
  };
  const cancel = () => {
    setPreview(null);
    void controller.discardSkill();
  };
  const install = () => {
    setPreview(null);
    controller.installSkill().catch((reason: unknown) => setError(errorMessage(reason)));
  };
  const exportArchive = (name: string) => {
    setError(null);
    controller.exportSkill(name).catch((reason: unknown) => setError(errorMessage(reason)));
  };

  return (
    <>
      <Section
        title={
          <div className="settings-section-head">
            <span>{t("ui.settings.tab.skills")}</span>
            <Pressable className="button" onPress={pick}>
              <Icon name="import" size={14} />
              <span>{t("ui.skills.import")}</span>
            </Pressable>
          </div>
        }
      >
        {error && <div className="small danger">{error}</div>}
        {app.skills.map((skill) => (
          <SkillRow key={skill.name} skill={skill} onExport={() => exportArchive(skill.name)} onRemove={() => setRemoving(skill)} />
        ))}
      </Section>
      <Dialog
        open={preview !== null}
        title={t(preview?.exists ? "ui.skills.overwriteTitle" : "ui.skills.importTitle")}
        onClose={cancel}
        footer={
          <>
            <Pressable className="button" onPress={cancel}>{t("ui.cancel")}</Pressable>
            <Pressable className="button button-primary" onPress={install}>{t("ui.skills.import")}</Pressable>
          </>
        }
      >
        {preview && (
          <div className="connector-form">
            <span className="settings-row-text">
              <span className="settings-row-label">{preview.name}</span>
              <span className="settings-row-description">{skillDetail(preview, t)}</span>
            </span>
            {scriptCount(preview) > 0 && (
              <div className="connector-warning">
                <Icon name="alert" size={14} tone="warm" />
                <span>{t("ui.skills.warning")}</span>
              </div>
            )}
          </div>
        )}
      </Dialog>
      <ConfirmDialog
        subject={removing ? t("ui.skills.removeConfirm", { name: removing.name }) : null}
        title={t("ui.skills.remove")}
        confirmLabel={t("ui.remove")}
        onConfirm={() => {
          if (removing) void controller.deleteSkill(removing.name);
          setRemoving(null);
        }}
        onClose={() => setRemoving(null)}
      />
    </>
  );
}

function LinkRow({ label, url }: { label: string; url: string }) {
  const controller = useController();
  return (
    <Pressable className="settings-row settings-link" title={url} onPress={() => void controller.openUrl(url)}>
      <span className="settings-row-text">
        <span className="settings-row-label">{label}</span>
      </span>
      <Icon name="external" size={14} />
    </Pressable>
  );
}

function AboutTab() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  return (
    <>
      <Section
        title={
          <Pressable className="about-logo-link" label="EXPRESSIVE" title={REPOSITORY_URL} onPress={() => void controller.openUrl(REPOSITORY_URL)}>
            <span className="logo about-logo" />
          </Pressable>
        }
      >
        <Row label={t("ui.settings.version")}>
          <span className="settings-row-value">{app.version}</span>
        </Row>
        <Row label={t("ui.settings.license")}>
          <span className="settings-row-value">Apache-2.0</span>
        </Row>
      </Section>
      <Section title={t("ui.settings.contributors")}>
        {CONTRIBUTORS.map((id) => <LinkRow key={id} label={id} url={`https://github.com/${id}`} />)}
      </Section>
      <Section title={t("ui.settings.section.openSource")}>
        {OPEN_SOURCE.map((entry) => (
          <Row key={entry.name} label={entry.name}>
            <span className="settings-row-value">{entry.license}</span>
          </Row>
        ))}
      </Section>
    </>
  );
}

export function Settings() {
  const t = useT();
  const app = useAppState();
  const [tab, setTab] = useState<SettingsTab>(app.settingsTab);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const tabs = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measureEdges = () => {
    const node = tabs.current;
    if (!node) return;
    setEdges({ start: node.scrollLeft > 1, end: node.scrollLeft + node.clientWidth < node.scrollWidth - 1 });
  };

  useEffect(() => {
    measureEdges();
    window.addEventListener("resize", measureEdges);
    return () => window.removeEventListener("resize", measureEdges);
  }, []);

  return (
    <div className="settings-layout">
      <div
        ref={tabs}
        className={`settings-tabs${edges.start ? " fade-start" : ""}${edges.end ? " fade-end" : ""}`}
        role="tablist"
        onScroll={measureEdges}
        onWheel={(event) => {
          if (event.currentTarget.scrollWidth > event.currentTarget.clientWidth && Math.abs(event.deltaY) > Math.abs(event.deltaX)) event.currentTarget.scrollLeft += event.deltaY;
        }}
      >
        {TABS.map((entry) => (
          <div
            key={entry.id}
            role="tab"
            aria-selected={tab === entry.id}
            tabIndex={0}
            className={`settings-tab${tab === entry.id ? " is-selected" : ""}`}
            onClick={(event) => {
              setTab(entry.id);
              event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
            }}
            onKeyDown={(event) => event.key === "Enter" && setTab(entry.id)}
          >
            <Icon name={entry.icon} size={15} />
            <span>{t(entry.label)}</span>
          </div>
        ))}
      </div>
      <div className="settings-body">
        <div className="settings-content">
          {tab === "general" && <GeneralTab />}
          {tab === "agent" && <AgentTab />}
          {tab === "connectors" && <ConnectorsTab />}
          {tab === "skills" && <SkillsTab />}
          {tab === "personal" && <PersonalTab onOpenMemory={() => setMemoryOpen(true)} />}
          {tab === "about" && <AboutTab />}
          {tab === "account" && (
            <Section title={t("ui.settings.section.api")}>
              <ApiKeyRow />
            </Section>
          )}
        </div>
      </div>
      <Dialog open={memoryOpen} size="large" title={t("ui.settings.memoryManage")} onClose={() => setMemoryOpen(false)}>
        <MemoryList />
      </Dialog>
    </div>
  );
}
