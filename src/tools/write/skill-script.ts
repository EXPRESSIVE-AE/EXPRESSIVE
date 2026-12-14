import description from "../../prompts/tools/run_skill_script.md";
import { loadSettings } from "../../storage/settings";
import { readSkillFile, skillFolderPath } from "../../storage/skills";
import { toErrorPayload, ToolError } from "../errors";
import { str } from "../input";
import { requireEnabledSkill } from "../read/skills";
import { runAeScript } from "../script-runner";
import { jsonError, type ToolDefinition } from "../types";

function argsOf(input: Record<string, unknown>): Record<string, unknown> {
  return input.args && typeof input.args === "object" && !Array.isArray(input.args) ? (input.args as Record<string, unknown>) : {};
}

export const runSkillScript: ToolDefinition = {
  name: "run_skill_script",
  access: "write",
  feature: "script",
  description,
  inputSchema: {
    type: "object",
    properties: {
      skill: { type: "string", description: "Name of the skill." },
      script: { type: "string", description: "File name inside the skill's scripts folder, ending in .js." },
      args: { type: "object", description: "Values passed to the script as args." },
      summary: { type: "string", description: "One sentence, in the user's language, saying what running the script will do." },
    },
    required: ["skill", "script", "summary"],
  },
  summarize(input, t) {
    return t("tool.run_skill_script", { skill: String(input.skill ?? ""), script: String(input.script ?? "") });
  },
  describeChanges(input) {
    const args = argsOf(input);
    return [String(input.summary ?? ""), `${String(input.skill ?? "")}/scripts/${String(input.script ?? "")}`, ...(Object.keys(args).length > 0 ? [JSON.stringify(args)] : [])];
  },
  async execute(input) {
    try {
      const skill = str(input, "skill");
      const script = str(input, "script");
      if (!script.endsWith(".js")) throw new ToolError("not_a_script", `${script} is not a .js script.`, "Only .js files in the scripts folder can run.");
      if (!(await loadSettings()).scriptExecution) throw new ToolError("scripts_disabled", "Script execution is turned off in the settings.");
      await requireEnabledSkill(skill);
      const code = await readSkillFile(skill, `scripts/${script}`);
      return runAeScript(code, `EXPRESSIVE: ${skill}`, { args: argsOf(input), skillPath: await skillFolderPath(skill) });
    } catch (error) {
      return jsonError(toErrorPayload(error));
    }
  },
};
