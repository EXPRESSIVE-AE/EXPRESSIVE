import CONNECTORS_PROMPT from "../prompts/connectors.md";
import MEMORY_PROMPT from "../prompts/memory.md";
import RENDER_PROMPT from "../prompts/render.md";
import SCRIPT_PROMPT from "../prompts/script.md";
import SESSIONS_PROMPT from "../prompts/sessions.md";
import SKILLS_PROMPT from "../prompts/skills.md";
import SYSTEM_PROMPT from "../prompts/system.md";
import WEB_PROMPT from "../prompts/web.md";
import type { ToolSpec } from "../providers/provider";
import type { HostTool, SkillInfo } from "../shared/protocol";
import type { Settings } from "../shared/settings";
import type { ToolFeature } from "../tools/types";

export type FeatureSettings = Pick<Settings, "memoryEnabled" | "sessionReference" | "webAccess" | "rendering" | "scriptExecution">;

const WEB_TOOLS: ToolSpec = { name: "web", description: "", inputSchema: { type: "object" }, native: "web" };

const SCRIPTS_RUNNABLE =
  "Some skills include .js scripts in their scripts folder. Run them with run_skill_script, which executes them inside After Effects as one undo step; scripts in other languages, such as Python or shell scripts, cannot run here, so follow the instructions around them instead.";
const SCRIPTS_DISABLED = "Script execution is turned off, so scripts inside skills cannot run in this conversation; use the skills as instructions only.";

function scriptNames(skill: SkillInfo): string[] {
  return skill.files.filter((file) => file.kind === "script").map((file) => file.path.slice("scripts/".length));
}

function resourcePaths(skill: SkillInfo): string[] {
  return skill.files.filter((file) => file.kind === "resource").map((file) => file.path);
}

export function skillsPrompt(skills: SkillInfo[], scriptExecution: boolean): string | null {
  if (skills.length === 0) return null;
  const list = skills.map((skill) => {
    const names = scriptNames(skill);
    const scripts = names.length > 0 ? ` scripts="${names.join(", ")}"` : "";
    const paths = resourcePaths(skill);
    const resources = paths.length > 0 ? ` resources="${paths.join(", ")}"` : "";
    return `<skill name="${skill.name}"${scripts}${resources}>${skill.description}</skill>`;
  });
  return SKILLS_PROMPT.replace("{scripts}", scriptExecution ? SCRIPTS_RUNNABLE : SCRIPTS_DISABLED).replace("{list}", list.join("\n"));
}

export function buildSystemPrompt(settings: FeatureSettings, tools: HostTool[], skills: SkillInfo[]): string {
  const sections = [
    SYSTEM_PROMPT,
    settings.sessionReference ? SESSIONS_PROMPT : null,
    skillsPrompt(skills, settings.scriptExecution),
    settings.webAccess ? WEB_PROMPT : null,
    settings.rendering ? RENDER_PROMPT : null,
    settings.scriptExecution ? SCRIPT_PROMPT : null,
    tools.some((tool) => tool.connector) ? CONNECTORS_PROMPT : null,
    settings.memoryEnabled ? MEMORY_PROMPT : null,
  ];
  return sections
    .filter((section) => section !== null)
    .map((section) => section.trim())
    .join("\n\n");
}

export function buildToolSpecs(settings: FeatureSettings, tools: HostTool[]): ToolSpec[] {
  const features: Record<ToolFeature, boolean> = {
    sessions: settings.sessionReference,
    web: settings.webAccess,
    render: settings.rendering,
    script: settings.scriptExecution,
  };
  const specs: ToolSpec[] = tools
    .filter((tool) => (settings.memoryEnabled || tool.native !== "memory") && (!tool.feature || features[tool.feature]))
    .map(({ name, description, inputSchema, access, connector, native }) => ({
      name,
      description,
      inputSchema: access === "write" && connector === undefined && !inputSchema.properties?.summary
        ? {
            ...inputSchema,
            properties: {
              ...inputSchema.properties,
              summary: { type: "string", description: "One sentence in the user's language explaining what this call will change and why." },
            },
            required: [...(inputSchema.required ?? []), "summary"],
          }
        : inputSchema,
      ...(native ? { native } : {}),
    }));
  return settings.webAccess ? [...specs, WEB_TOOLS] : specs;
}
