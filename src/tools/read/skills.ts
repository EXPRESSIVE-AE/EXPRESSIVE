import description from "../../prompts/tools/read_skill.md";
import { loadSettings } from "../../storage/settings";
import { kindOf, readSkillBytes, readSkillFile, skillFilePath } from "../../storage/skills";
import { bytesToBase64 } from "../../util/base64";
import { toErrorPayload, ToolError } from "../errors";
import { optStr, str } from "../input";
import { jsonError, type ToolContent, type ToolDefinition, type ToolOutcome } from "../types";
import { runRead } from "./run-read";

type ImageType = Extract<ToolContent, { type: "image" }>["mediaType"];

const IMAGE_TYPES: Record<string, ImageType> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

function imageType(path: string): ImageType | null {
  return IMAGE_TYPES[path.slice(path.lastIndexOf(".") + 1).toLowerCase()] ?? null;
}

export async function requireEnabledSkill(skill: string): Promise<void> {
  if ((await loadSettings()).disabledSkills.includes(skill)) throw new ToolError("skill_disabled", `The skill ${skill} is turned off.`);
}

async function readImage(input: Record<string, unknown>, path: string, mediaType: ImageType): Promise<ToolOutcome> {
  try {
    const skill = str(input, "skill");
    await requireEnabledSkill(skill);
    const bytes = await readSkillBytes(skill, path);
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      throw new ToolError("image_too_large", `${path} is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MB, above the 5 MB limit for images.`, "Import it with edit_items and view it with get_media_frame instead.");
    }
    return {
      content: [
        { type: "text", text: JSON.stringify({ skill, path, file: await skillFilePath(skill, path) }) },
        { type: "image", mediaType, base64: bytesToBase64(bytes) },
      ],
      isError: false,
    };
  } catch (error) {
    return jsonError(toErrorPayload(error));
  }
}

export const readSkill: ToolDefinition = {
  name: "read_skill",
  access: "read",
  description,
  inputSchema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "Name of the skill." },
      path: { type: "string", description: "File inside the skill folder. Defaults to SKILL.md." },
    },
    required: ["skill"],
  },
  summarize(input, t) {
    return t("tool.read_skill", { skill: String(input.skill ?? "") });
  },
  async execute(input) {
    const path = optStr(input, "path") ?? "SKILL.md";
    const mediaType = kindOf(path) === "resource" ? imageType(path) : null;
    if (mediaType) return readImage(input, path, mediaType);
    return runRead(async () => {
      const skill = str(input, "skill");
      await requireEnabledSkill(skill);
      if (kindOf(path) === "resource") return { skill, path, file: await skillFilePath(skill, path) };
      return { skill, path, text: await readSkillFile(skill, path) };
    });
  },
};
