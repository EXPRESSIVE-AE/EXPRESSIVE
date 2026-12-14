import type { MessageKey } from "../i18n";
import type { EnvironmentValues } from "../shared/protocol";
import type { Answer, Question } from "../tools/ask-user";
import type { ToolAccess } from "../tools/types";

export interface Attachment {
  name: string;
  path: string;
  kind: "image" | "video" | "file";
  preview: string | null;
}

export interface Mention {
  label: string;
  reference: string;
}

export interface AppliedState {
  instructions: string | null;
  environment: EnvironmentValues | null;
  skills: string | null;
}

export interface UserAnchor {
  historyStart: number;
  historyEnd: number;
  before: AppliedState;
  after: AppliedState;
}

export type ToolStatus = "preparing" | "awaiting_approval" | "awaiting_answer" | "running" | "done" | "failed" | "rejected" | "interrupted";

export type TranscriptItem =
  | { kind: "user"; id: string; text: string; attachments: Attachment[]; mentions: Mention[]; anchor?: UserAnchor }
  | { kind: "thinking"; id: string; text: string; startedAt: number; endedAt: number | null }
  | { kind: "text"; id: string; text: string }
  | {
      kind: "tool";
      id: string;
      callId: string;
      name: string;
      access: ToolAccess;
      connector?: string;
      status: ToolStatus;
      summary: string;
      approvalSummary?: string;
      changes: string[];
      input: Record<string, unknown>;
      output: string | null;
      image: string | null;
      rejection: string | null;
      questions: Question[] | null;
      answers: Answer[] | null;
    }
  | { kind: "notice"; id: string; tone: "info" | "error"; key: MessageKey; vars: Record<string, string> };

export type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;
