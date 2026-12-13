import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { Attachment, Mention, ToolItem, ToolStatus } from "../../agent/transcript";
import type { MentionItem } from "../../shared/protocol";
import type { MessageKey, Translate } from "../../i18n";
import { selectedModel, type PermissionMode } from "../../shared/settings";
import { COMMANDS, findCommand, matchOptions, type Command, type CommandContext } from "../commands";
import { isReadOnlySession } from "../controller";
import { ApprovalCard } from "./ApprovalCard";
import { AttachmentTile } from "./AttachmentTile";
import { contextUsed } from "../context";
import { ContextUsage } from "./ContextUsage";
import { Dropdown } from "./Dropdown";
import { Field } from "./Field";
import { Icon, type IconName } from "./icons";
import { Picker, type PickerRow } from "./Picker";
import { ModelMenu } from "./ModelMenu";
import { shortcutLabel } from "../shortcuts";
import { useAgentState, useAppState, useController, useT } from "./store";
import { Pressable } from "./Pressable";
import { QuestionCard } from "./QuestionCard";

type Suggestion = { kind: "mention"; start: number; query: string } | { kind: "command"; query: string } | { kind: "argument"; command: Command; query: string };

const LAYER_KINDS = ["text", "shape", "camera", "light", "null", "precomp", "adjustment", "solid", "footage", "placeholder"];

const MENTION_ICONS: Record<MentionItem["kind"], IconName> = { layer: "layers", composition: "movie", footage: "file" };

function mentionRow(item: MentionItem, t: Translate): PickerRow {
  const row = { key: `${item.kind}-${item.id}`, label: item.name, icon: MENTION_ICONS[item.kind] };
  if (item.kind !== "layer") return { ...row, detail: item.detail, group: t(item.kind === "composition" ? "ui.mention.compositions" : "ui.mention.footage") };
  return { ...row, detail: LAYER_KINDS.includes(item.detail) ? t(`kind.${item.detail}` as MessageKey) : item.detail, group: item.group };
}

function detect(value: string, caret: number): Suggestion | null {
  if (value.startsWith("/") && !value.includes("\n")) {
    const argument = value.match(/^\/(\S+)\s(.*)$/);
    if (argument) {
      const command = findCommand(argument[1]!);
      return command?.options ? { kind: "argument", command, query: argument[2]! } : null;
    }
    const name = value.match(/^\/(\S*)$/);
    if (name) return { kind: "command", query: name[1]! };
  }
  const mention = value.slice(0, caret).match(/(?:^|\s)@([^\s@]*)$/);
  return mention ? { kind: "mention", start: caret - mention[1]!.length - 1, query: mention[1]! } : null;
}

const ABSOLUTE_PATH = /^(\/|[A-Za-z]:[\\/])/;

function insertedText(before: string, after: string): string {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let end = 0;
  while (end < before.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  return after.slice(start, after.length - end);
}

function droppedPaths(before: string, after: string): string[] {
  const lines = insertedText(before, after).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length > 0 && lines.every((line) => ABSOLUTE_PATH.test(line)) ? lines : [];
}

export function Composer() {
  const t = useT();
  const controller = useController();
  const app = useAppState();
  const agent = useAgentState();
  const readOnly = isReadOnlySession(agent.session, app.project);
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [mentions, setMentions] = useState<Mention[]>([]);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [candidates, setCandidates] = useState<MentionItem[]>([]);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement | null>(null);
  const mentionRequest = useRef(0);
  const restored = useRef<string | null>(null);
  const dropBase = useRef<string | null>(null);

  const focusAt = (caret: number) => {
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(caret, caret);
    });
  };

  const rememberMention = (mention: Mention) => {
    setMentions((current) => [...current.filter((entry) => entry.label !== mention.label), mention]);
  };

  const insertMention = (mention: Mention) => {
    const inserted = `@${mention.label} `;
    setText(inserted);
    rememberMention(mention);
    focusAt(inserted.length);
  };

  const context: CommandContext = { controller, t, language: app.language, insertMention };
  const mentionQuery = suggestion?.kind === "mention" ? suggestion.query : null;

  useEffect(() => {
    if (mentionQuery === null) {
      setCandidates([]);
      return;
    }
    const request = ++mentionRequest.current;
    void controller.listMentionables(mentionQuery).then((items) => {
      if (request !== mentionRequest.current) return;
      setCandidates(items);
      setActive(0);
    });
  }, [mentionQuery]);

  useEffect(() => {
    const draft = agent.restoredDraft;
    if (!draft || restored.current === draft.id) return;
    restored.current = draft.id;
    setText((current) => (current ? `${draft.text}\n\n${current}` : draft.text));
  }, [agent.restoredDraft]);

  const model = selectedModel(app.models, app.settings);
  const canSend = text.trim() !== "";

  const isAvailable = (command: Command) => command.available?.(context) !== false;
  const commands = suggestion?.kind === "command" ? COMMANDS.filter((command) => isAvailable(command) && command.name.startsWith(suggestion.query.toLowerCase())) : [];
  const options = suggestion?.kind === "argument" && isAvailable(suggestion.command) ? matchOptions(suggestion.command.options!(context), suggestion.query) : [];

  const pickerRows = (): PickerRow[] => {
    switch (suggestion?.kind) {
      case "mention":
        return candidates.map((item) => mentionRow(item, t));
      case "command":
        return commands.map((command) => ({ key: command.name, label: `/${command.name}`, detail: t(command.description) }));
      case "argument":
        return options.map((option) => ({ key: option.value, label: option.label, detail: option.detail, selected: option.selected }));
      default:
        return [];
    }
  };
  const rows = pickerRows();
  const activeRow = Math.min(active, rows.length - 1);

  const reset = () => {
    setText("");
    setAttachments([]);
    setMentions([]);
    setSuggestion(null);
  };

  const submit = (now: boolean) => {
    if (!canSend) return;
    void controller.send(text.trim(), attachments, now, mentions);
    reset();
  };

  const execute = (command: Command, value: string | null) => {
    setText("");
    setSuggestion(null);
    void command.run(context, value);
  };

  const change = (value: string) => {
    const base = dropBase.current;
    dropBase.current = null;
    const paths = base === null ? [] : droppedPaths(base, value);
    if (base !== null && paths.length > 0) {
      setText(base);
      void controller.attachPaths(paths).then(addAttachments, () => setText(value));
      return;
    }
    setText(value);
    const next = detect(value, area.current?.selectionStart ?? value.length);
    if (next?.kind === "argument" && suggestion?.kind !== "argument") void next.command.prepare?.(context);
    setSuggestion(next);
    setActive(0);
  };

  const pickMention = (item: MentionItem, start: number, query: string) => {
    const inserted = `@${item.name} `;
    const next = text.slice(0, start) + inserted + text.slice(start + 1 + query.length);
    setText(next);
    rememberMention({ label: item.name, reference: item.reference });
    setSuggestion(null);
    focusAt(start + inserted.length);
  };

  const pick = (index: number) => {
    if (suggestion?.kind === "mention") {
      pickMention(candidates[index]!, suggestion.start, suggestion.query);
    } else if (suggestion?.kind === "command") {
      const command = commands[index]!;
      if (!command.options) {
        execute(command, null);
        return;
      }
      const next = `/${command.name} `;
      void command.prepare?.(context);
      setText(next);
      setSuggestion({ kind: "argument", command, query: "" });
      setActive(0);
      focusAt(next.length);
    } else if (suggestion?.kind === "argument") {
      execute(suggestion.command, options[index]!.value);
    }
  };

  const runTyped = (): boolean => {
    const match = text.trim().match(/^\/(\S+)(?:\s+(.*))?$/);
    const command = match ? findCommand(match[1]!) : undefined;
    if (!match || !command) return false;
    if (!isAvailable(command)) return true;
    if (!command.options) {
      execute(command, null);
      return true;
    }
    const wanted = (match[2] ?? "").trim().toLowerCase();
    const option = command.options(context).find((candidate) => candidate.value.toLowerCase() === wanted || candidate.label.toLowerCase() === wanted);
    if (option) execute(command, option.value);
    return true;
  };

  const recallLastMessage = (): boolean => {
    const last = [...(agent.session?.transcript ?? [])].reverse().find((entry) => entry.kind === "user");
    if (last?.kind !== "user") return false;
    setText(last.text);
    setMentions(last.mentions);
    addAttachments(last.attachments);
    focusAt(last.text.length);
    return true;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (suggestion && event.key === "Escape") {
      event.preventDefault();
      setSuggestion(null);
      return;
    }
    if (suggestion && rows.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((current) => (current + step + rows.length) % rows.length);
        return;
      }
      if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
        event.preventDefault();
        pick(activeRow);
        return;
      }
    }
    if (event.key === "ArrowUp" && text === "" && recallLastMessage()) {
      event.preventDefault();
      return;
    }
    if (event.key !== "Enter") return;
    const modifier = event.metaKey || event.ctrlKey;
    const sendNow = app.settings.sendKey === "enter" ? modifier && !event.shiftKey : modifier && event.shiftKey;
    const send = app.settings.sendKey === "enter" ? !event.shiftKey : modifier;
    if (!send) return;
    event.preventDefault();
    if (runTyped()) return;
    submit(agent.running && sendNow);
  };

  const addAttachments = (added: Attachment[]) => {
    setAttachments((current) => [...current, ...added.filter((file) => !current.some((existing) => existing.path === file.path))]);
  };

  const attach = async () => {
    addAttachments(await controller.pickFiles());
  };

  useEffect(() => {
    const node = area.current;
    if (!node) return;
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType === "insertFromDrop") dropBase.current = node.value;
    };
    node.addEventListener("beforeinput", onBeforeInput);
    return () => node.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const toolWith = (status: ToolStatus) => agent.session?.transcript.find((entry): entry is ToolItem => entry.kind === "tool" && entry.status === status);
  const question = toolWith("awaiting_answer");
  const approval = toolWith("awaiting_approval");

  return (
    <div className="composer-area">
      {approval && <ApprovalCard key={approval.id} item={approval} />}
      {question && <QuestionCard key={question.id} item={question} />}
      <div
        className={`composer${readOnly ? " is-disabled" : ""}`}
        onMouseDown={(event) => {
          if ((event.target as HTMLElement).closest('[role="button"], textarea, input')) return;
          event.preventDefault();
          area.current?.focus();
        }}
      >
        {suggestion && rows.length > 0 && <Picker rows={rows} active={activeRow} onPick={pick} onHover={setActive} />}
        {attachments.length > 0 && (
          <div className="tiles">
            {attachments.map((file) => (
              <AttachmentTile
                key={file.path}
                file={file}
                removeLabel={t("ui.removeAttachment")}
                onRemove={() => setAttachments((current) => current.filter((entry) => entry.path !== file.path))}
              />
            ))}
          </div>
        )}
        <div className="composer-row">
          <Pressable className="icon-button" label={t("ui.attach")} onPress={() => void attach()}>
            <Icon name="plus" />
          </Pressable>
          <Field multiline autoGrow className="composer-input no-scrollbar" placeholder={agent.running ? t("ui.queueHint", { key: shortcutLabel(app.platform, app.settings.sendKey === "enter" ? ["enter"] : ["mod", "enter"]) }) : t("ui.inputPlaceholder")} value={text} onChange={change} onKeyDown={onKeyDown} areaRef={area} onBlur={() => setSuggestion(null)} />
          {agent.running && !canSend ? (
            <Pressable className="icon-button icon-button-stop" label={t("ui.stop")} onPress={() => controller.agent.stop()}>
              <Icon name="stop" size={12} tone="inverse" />
            </Pressable>
          ) : (
            <Pressable className={`icon-button icon-button-primary${canSend ? "" : " is-dim"}`} label={agent.running ? t("ui.queue") : t("ui.send")} onPress={() => submit(false)}>
              <Icon name="send" size={14} tone={canSend ? "onAccent" : "muted"} />
            </Pressable>
          )}
        </div>
      </div>
      <div className="controls">
        {app.models.length > 0 && <ModelMenu />}
        <Dropdown<PermissionMode>
          value={app.settings.permissionMode}
          options={[
            { value: "ask", label: t("ui.mode.ask"), description: t("ui.mode.askDescription") },
            { value: "bypass", label: t("ui.mode.bypass"), description: t("ui.mode.bypassDescription") },
          ]}
          onChange={(value) => controller.setPermissionMode(value)}
        />
        {model?.contextWindow && (
          <ContextUsage
            used={contextUsed(app.contextParts, agent.session?.contextTokens ?? 0)}
            total={model.contextWindow}
            language={app.language}
            label={t("info.context")}
            onOpen={() => controller.setDialog("context")}
          />
        )}
      </div>
    </div>
  );
}
