import { useEffect, useRef, useState } from "react";
import type { Mention, ToolItem, ToolStatus, TranscriptItem } from "../../agent/transcript";
import type { OutgoingMessage } from "../../agent/agent";
import type { MessageKey } from "../../i18n";
import { AttachmentTile } from "./AttachmentTile";
import { CopyButton } from "./CopyButton";
import { Icon } from "./icons";
import { Markdown } from "./Markdown";
import { Field } from "./Field";
import { useController, useT } from "./store";
import { Pressable } from "./Pressable";

type ThinkingItem = Extract<TranscriptItem, { kind: "thinking" }>;
type Activity = ThinkingItem | ToolItem;
type Block = { kind: "single"; item: TranscriptItem } | { kind: "activity"; items: Activity[] };

const STATUS_LABELS: Partial<Record<ToolStatus, MessageKey>> = {
  rejected: "ui.status.rejected",
  interrupted: "ui.status.interrupted",
  failed: "ui.status.failed",
};

function isActivity(item: TranscriptItem): item is Activity {
  return item.kind === "thinking" || item.kind === "tool";
}

function blocksOf(items: TranscriptItem[]): Block[] {
  const blocks: Block[] = [];
  for (const item of items) {
    const last = blocks[blocks.length - 1];
    if (isActivity(item) && last?.kind === "activity") last.items.push(item);
    else if (isActivity(item)) blocks.push({ kind: "activity", items: [item] });
    else blocks.push({ kind: "single", item });
  }
  return blocks;
}

function groupTools(items: Activity[]): Array<ThinkingItem | ToolItem[]> {
  const groups: Array<ThinkingItem | ToolItem[]> = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (item.kind === "thinking") groups.push(item);
    else if (Array.isArray(last)) last.push(item);
    else groups.push([item]);
  }
  return groups;
}

function withMentions(text: string, mentions: Mention[]) {
  const labels = mentions.map((mention) => `@${mention.label}`).sort((a, b) => b.length - a.length);
  if (labels.length === 0) return text;
  const pattern = new RegExp(`(${labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "g");
  return text.split(pattern).map((part, index) => (labels.includes(part) ? <span key={index} className="mention">{part}</span> : part));
}

function UserMessage({ item, editing, canEdit, onEdit, onCancel }: { item: Extract<TranscriptItem, { kind: "user" }>; editing: boolean; canEdit: boolean; onEdit: () => void; onCancel: () => void }) {
  const t = useT();
  const controller = useController();
  const [draft, setDraft] = useState(item.text);
  const submit = () => {
    if (!draft.trim()) return;
    onCancel();
    void controller.agent.edit(item.id, draft.trim());
  };
  if (editing) {
    return (
      <div className="user-edit">
        <Field
          multiline
          autoGrow
          className="user-edit-input"
          value={draft}
          onChange={setDraft}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            submit();
          }}
        />
        <div className="button-row">
          <Pressable className="button" onPress={onCancel}>{t("ui.cancel")}</Pressable>
          <Pressable className="button button-primary" onPress={submit}>{t("ui.send")}</Pressable>
        </div>
      </div>
    );
  }
  return (
    <div className="user-message">
      {item.attachments.length > 0 && (
        <div className="tiles tiles-end">
          {item.attachments.map((file) => <AttachmentTile key={file.path} file={file} />)}
        </div>
      )}
      <div className="bubble">{withMentions(item.text, item.mentions)}</div>
      <div className="message-actions">
        <CopyButton text={() => item.text} />
        {canEdit && (
          <Pressable className="message-action" label={t("ui.edit")} onPress={() => { setDraft(item.text); onEdit(); }}>
            <Icon name="pencil" size={14} />
          </Pressable>
        )}
      </div>
    </div>
  );
}

function QueuedMessage({ message, editing }: { message: OutgoingMessage; editing: boolean }) {
  const t = useT();
  const controller = useController();
  const [draft, setDraft] = useState(message.text);
  const save = () => {
    if (!draft.trim()) return;
    controller.agent.saveQueued(message.id, draft.trim());
  };
  if (editing) {
    return (
      <div className="user-edit">
        <Field
          multiline
          autoGrow
          className="user-edit-input"
          value={draft}
          onChange={setDraft}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey) return;
            event.preventDefault();
            save();
          }}
        />
        <div className="button-row">
          <Pressable className="button" onPress={() => controller.agent.releaseQueued()}>{t("ui.cancel")}</Pressable>
          <Pressable className="button button-primary" onPress={save}>{t("ui.save")}</Pressable>
        </div>
      </div>
    );
  }
  return (
    <div className="user-message">
      {message.attachments.length > 0 && (
        <div className="tiles tiles-end">
          {message.attachments.map((file) => <AttachmentTile key={file.path} file={file} />)}
        </div>
      )}
      <div className="bubble is-queued">{withMentions(message.text, message.mentions)}</div>
      <div className="message-actions">
        <Pressable
          className="message-action"
          label={t("ui.edit")}
          onPress={() => {
            if (controller.agent.holdQueued(message.id)) setDraft(message.text);
          }}
        >
          <Icon name="pencil" size={14} />
        </Pressable>
        <Pressable className="message-action" label={t("ui.cancelQueued")} onPress={() => controller.agent.cancelQueued(message.id)}>
          <Icon name="close" size={14} />
        </Pressable>
      </div>
    </div>
  );
}

function ResponseActions({ texts, canRegenerate }: { texts: string[]; canRegenerate: boolean }) {
  const t = useT();
  const controller = useController();
  return (
    <div className="message-actions message-actions-start">
      <CopyButton text={() => texts.join("\n\n")} />
      {canRegenerate && (
        <Pressable className="message-action" label={t("ui.regenerate")} onPress={() => controller.agent.regenerate()}>
          <Icon name="regenerate" size={14} />
        </Pressable>
      )}
    </div>
  );
}

export function Thinking({ item }: { item: ThinkingItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const seconds = item.endedAt === null ? null : Math.max(1, Math.round((item.endedAt - item.startedAt) / 1000));
  return (
    <div className="thinking">
      <Pressable className="row-button" onPress={() => setOpen(!open)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        <Icon name="bulb" size={14} />
        <span>{seconds === null ? t("ui.thinking") : t("ui.thought", { seconds })}</span>
      </Pressable>
      {open && item.text && <div className="thinking-text"><Markdown text={item.text} /></div>}
    </div>
  );
}

function StatusIcon({ item }: { item: ToolItem }) {
  switch (item.status) {
    case "done":
      return <Icon name="check" size={14} tone="ok" />;
    case "failed":
      return <Icon name="alert" size={14} tone="danger" />;
    case "rejected":
    case "interrupted":
      return <Icon name="close" size={14} tone="muted" />;
    case "awaiting_answer":
      return <Icon name="question" size={14} tone="accent" />;
    case "awaiting_approval":
      return <Icon name="pencil" size={14} tone="warm" />;
    default:
      return <span className="spinner" />;
  }
}

export function ToolRow({ item }: { item: ToolItem }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const statusKey = STATUS_LABELS[item.status];
  const statusLabel = statusKey ? t(statusKey) : null;
  const isScript = item.name === "run_script";
  return (
    <div className="tool">
      <Pressable className="row-button" onPress={() => setOpen(!open)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        <StatusIcon item={item} />
        <span className="tool-summary">{item.summary}</span>
        {statusLabel && <span className="muted small">{statusLabel}</span>}
      </Pressable>
      {item.rejection && <div className="muted small indent">{item.rejection}</div>}
      {item.answers && (
        <div className="indent small">
          {item.answers.map((answer, index) => (
            <div key={index}>{[...answer.selected, ...(answer.text ? [answer.text] : [])].join(", ")}</div>
          ))}
        </div>
      )}
      {item.image && (
        <img className={zoomed ? "frame frame-zoomed" : "frame"} src={`data:image/png;base64,${item.image}`} onClick={() => setZoomed(!zoomed)} />
      )}
      {open && (
        <div className="tool-details">
          {item.changes.length > 0 && !isScript && item.changes.map((line, index) => <div key={index} className="small">{line}</div>)}
          <div className="muted small">{t(isScript ? "ui.code" : "ui.input")}</div>
          <div className="code-block">{isScript ? String(item.input.code ?? "") : JSON.stringify(item.input, null, 2)}</div>
          {item.output && (
            <>
              <div className="muted small">{t("ui.result")}</div>
              <div className="code-block">{item.output.length > 4000 ? `${item.output.slice(0, 4000)}…` : item.output}</div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Notice({ item }: { item: Extract<TranscriptItem, { kind: "notice" }> }) {
  const t = useT();
  return (
    <div className={`notice${item.tone === "error" ? " notice-error" : ""}`}>
      <Icon name={item.tone === "error" ? "alert" : "info"} size={14} tone={item.tone === "error" ? "danger" : "default"} />
      <span>{t(item.key, item.vars)}</span>
    </div>
  );
}

function DetailedActivity({ items }: { items: Activity[] }) {
  return (
    <>
      {groupTools(items).map((group) => {
        if (!Array.isArray(group)) return <Thinking key={group.id} item={group} />;
        return (
          <div key={group[0]!.id} className="tool-group">
            {group.map((item) => <ToolRow key={item.id} item={item} />)}
          </div>
        );
      })}
    </>
  );
}

function CompactActivity({ items, active }: { items: Activity[]; active: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const tools = items.filter((item): item is ToolItem => item.kind === "tool");
  const thinking = items.length - tools.length;
  const failed = tools.filter((item) => item.status === "failed").length;
  const parts = [
    ...(thinking > 0 ? [t("ui.activity.thinking", { count: thinking })] : []),
    ...(tools.length > 0 ? [t("ui.activity.tools", { count: tools.length })] : []),
  ];
  return (
    <div className="activity">
      <Pressable className="activity-row" onPress={() => setOpen(!open)}>
        {active && <span className="spinner" />}
        <span className="activity-label">{parts.join(" · ")}</span>
        {failed > 0 && <span className="activity-failed">{t("ui.activity.failed", { count: failed })}</span>}
        <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
      </Pressable>
      {open && <div className="activity-detail"><DetailedActivity items={items} /></div>}
    </div>
  );
}

type Segment = { kind: "user"; item: Extract<TranscriptItem, { kind: "user" }> } | { kind: "response"; blocks: Block[] };

function segmentsOf(blocks: Block[]): Segment[] {
  const segments: Segment[] = [];
  for (const block of blocks) {
    if (block.kind === "single" && block.item.kind === "user") {
      segments.push({ kind: "user", item: block.item });
      continue;
    }
    const last = segments[segments.length - 1];
    if (last?.kind === "response") last.blocks.push(block);
    else segments.push({ kind: "response", blocks: [block] });
  }
  return segments;
}

function textsOf(blocks: Block[]): string[] {
  return blocks.flatMap((block) => (block.kind === "single" && block.item.kind === "text" && block.item.text.trim() ? [block.item.text] : []));
}

export function Transcript({ items, queued, editingQueued, running, compact, readOnly }: { items: TranscriptItem[]; queued: OutgoingMessage[]; editingQueued: string | null; running: boolean; compact: boolean; readOnly: boolean }) {
  const end = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [editing, setEditing] = useState<string | null>(null);
  const lastUserId = [...items].reverse().find((item) => item.kind === "user")?.id;
  useEffect(() => {
    const scroller = end.current?.closest(".main");
    if (!scroller) return;
    const onScroll = () => {
      following.current = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
    };
    scroller.addEventListener("scroll", onScroll);
    return () => scroller.removeEventListener("scroll", onScroll);
  }, []);
  useEffect(() => {
    following.current = true;
  }, [lastUserId]);
  useEffect(() => {
    if (following.current) end.current?.scrollIntoView({ block: "end" });
  }, [items, running, queued.length]);
  const segments = segmentsOf(blocksOf(items));
  const editIndex = editing ? segments.findIndex((segment) => segment.kind === "user" && segment.item.id === editing) : -1;
  const lastUser = [...segments].reverse().find((segment) => segment.kind === "user" && segment.item.anchor);

  const renderBlock = (block: Block, active: boolean) => {
    if (block.kind === "activity") {
      const key = block.items[0]!.id;
      return compact ? <CompactActivity key={key} items={block.items} active={active} /> : <DetailedActivity key={key} items={block.items} />;
    }
    const item = block.item;
    if (item.kind === "text") return <div key={item.id} className="assistant-text"><Markdown text={item.text} /></div>;
    if (item.kind === "notice") return <Notice key={item.id} item={item} />;
    return null;
  };

  return (
    <div className="transcript">
      {segments.map((segment, index) => {
        const faded = editIndex >= 0 && index > editIndex;
        if (segment.kind === "user") {
          return (
            <div key={segment.item.id} className={`turn${faded ? " is-faded" : ""}`}>
              <UserMessage
                item={segment.item}
                editing={editing === segment.item.id}
                canEdit={!running && !readOnly && !!segment.item.anchor}
                onEdit={() => setEditing(segment.item.id)}
                onCancel={() => setEditing(null)}
              />
            </div>
          );
        }
        const isLast = index === segments.length - 1;
        const texts = textsOf(segment.blocks);
        const previous = segments[index - 1];
        const canRegenerate = isLast && !running && !readOnly && previous?.kind === "user" && previous === lastUser;
        return (
          <div key={`response-${index}`} className={`turn response${isLast ? " is-last" : ""}${faded ? " is-faded" : ""}`}>
            {segment.blocks.map((block, blockIndex) => renderBlock(block, running && isLast && blockIndex === segment.blocks.length - 1))}
            {texts.length > 0 && !(running && isLast) && <ResponseActions texts={texts} canRegenerate={canRegenerate} />}
          </div>
        );
      })}
      {queued.map((message) => (
        <div key={message.id} className="turn">
          <QueuedMessage message={message} editing={editingQueued === message.id} />
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}
