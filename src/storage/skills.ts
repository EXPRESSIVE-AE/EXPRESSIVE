import { unzipSync, zipSync } from "fflate";
import type { storage } from "uxp";
import type { SkillFile, SkillInfo, SkillPreview } from "../shared/protocol";
import { childEntry, childFolder, copyFile, dataFolder, readText, removeEntry } from "./files";

const uxp = require("uxp");

const SKILL_FILE = "SKILL.md";
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STAGING_FOLDER = ".incoming";
const IGNORED = /(^|\/)(__MACOSX|\.DS_Store)(\/|$)/;
const TEXT_FILE = /\.(md|markdown|txt|json|csv|tsv|ya?ml|xml|html?|css|jsx?|tsx?|py|sh)$/i;

interface PendingSkill {
  name: string;
  files: Map<string, Uint8Array>;
}

let pending: PendingSkill | null = null;

const BLOCK_SCALAR = /^[>|][0-9+-]*$/;

function frontmatter(text: string): { name: string | null; description: string | null } {
  const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const lines = (match?.[1] ?? "").split(/\r?\n/);
  const values: Record<string, string> = {};
  for (let index = 0; index < lines.length; index++) {
    const field = lines[index]!.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!field) continue;
    const first = field[2]!.trim();
    const parts = BLOCK_SCALAR.test(first) ? [] : [first];
    while (index + 1 < lines.length && /^(\s|$)/.test(lines[index + 1]!)) parts.push(lines[++index]!.trim());
    values[field[1]!] = parts.filter(Boolean).join(" ").replace(/^(["'])(.*)\1$/, "$2");
  }
  return { name: values.name || null, description: values.description || null };
}

export function kindOf(path: string): SkillFile["kind"] {
  if (path.startsWith("scripts/") && path.endsWith(".js")) return "script";
  return TEXT_FILE.test(path) ? "doc" : "resource";
}

function safeSegments(path: string): string[] {
  const segments = path.split("/").filter((segment) => segment !== "");
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === ".." || segment.includes("\\"))) {
    throw new Error(`The path ${path} is not allowed in a skill.`);
  }
  return segments;
}

function skillsRoot(): Promise<storage.Folder> {
  return dataFolder(["skills"]);
}

async function listFiles(folder: storage.Folder, prefix = ""): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await folder.getEntries()) {
    const path = `${prefix}${entry.name}`;
    if (entry.isFolder) paths.push(...(await listFiles(entry as storage.Folder, `${path}/`)));
    else paths.push(path);
  }
  return paths;
}

async function skillFolder(name: string): Promise<storage.Folder> {
  const folder = NAME_PATTERN.test(name) ? await childEntry(await skillsRoot(), name) : null;
  if (!folder?.isFolder) throw new Error(`There is no skill named ${name}.`);
  return folder as storage.Folder;
}

function describe(name: string, text: string, paths: string[]): SkillInfo {
  return {
    name,
    description: frontmatter(text).description ?? "",
    files: paths.sort().map((path) => ({ path, kind: kindOf(path) })),
  };
}

export async function listSkills(): Promise<SkillInfo[]> {
  const skills: SkillInfo[] = [];
  for (const entry of await (await skillsRoot()).getEntries()) {
    if (!entry.isFolder || !NAME_PATTERN.test(entry.name)) continue;
    const folder = entry as storage.Folder;
    const file = await childEntry(folder, SKILL_FILE);
    if (!file?.isFile) continue;
    skills.push(describe(entry.name, await readText(file as storage.File), await listFiles(folder)));
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

async function skillFile(name: string, path: string): Promise<storage.File> {
  let current: storage.Entry = await skillFolder(name);
  for (const segment of safeSegments(path)) {
    const next = current.isFolder ? await childEntry(current as storage.Folder, segment) : null;
    if (!next) throw new Error(`The skill ${name} has no file ${path}.`);
    current = next;
  }
  if (!current.isFile) throw new Error(`${path} in the skill ${name} is a folder.`);
  return current as storage.File;
}

export async function skillFolderPath(name: string): Promise<string> {
  return (await skillFolder(name)).nativePath.replace(/[\\/]$/, "");
}

export async function readSkillBytes(name: string, path: string): Promise<ArrayBuffer> {
  return (await (await skillFile(name, path)).read({ format: uxp.storage.formats.binary })) as ArrayBuffer;
}

export async function readSkillFile(name: string, path: string): Promise<string> {
  return readText(await skillFile(name, path));
}

export async function skillFilePath(name: string, path: string): Promise<string> {
  return (await skillFile(name, path)).nativePath;
}

function archiveFiles(bytes: Uint8Array): Map<string, Uint8Array> {
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes);
  } catch {
    throw new Error("The file is not a valid ZIP archive.");
  }
  const files = new Map<string, Uint8Array>();
  for (const [path, data] of Object.entries(entries)) {
    if (path.endsWith("/") || IGNORED.test(path)) continue;
    files.set(safeSegments(path).join("/"), data);
  }
  return files;
}

function skillRoot(files: Map<string, Uint8Array>): string {
  if (files.has(SKILL_FILE)) return "";
  const tops = new Set([...files.keys()].map((path) => path.split("/")[0]));
  const [top] = [...tops];
  if (tops.size === 1 && top && files.has(`${top}/${SKILL_FILE}`)) return `${top}/`;
  throw new Error("The archive must contain one skill folder with a SKILL.md file.");
}

export async function previewSkillArchive(): Promise<SkillPreview | null> {
  const picked = await uxp.storage.localFileSystem.getFileForOpening({ types: ["zip", "skill"] });
  const file = Array.isArray(picked) ? picked[0] : picked;
  if (!file) return null;
  const files = archiveFiles(new Uint8Array((await file.read({ format: uxp.storage.formats.binary })) as ArrayBuffer));
  const root = skillRoot(files);
  const skillFiles = new Map<string, Uint8Array>();
  for (const [path, data] of files) if (path.startsWith(root)) skillFiles.set(path.slice(root.length), data);
  const text = new TextDecoder().decode(skillFiles.get(SKILL_FILE));
  const { name, description } = frontmatter(text);
  if (!name || !description) throw new Error("SKILL.md must start with a name and a description.");
  if (!NAME_PATTERN.test(name)) throw new Error(`The skill name ${name} may contain only lowercase letters, numbers and hyphens, up to 64 characters.`);
  pending = { name, files: skillFiles };
  const info = describe(name, text, [...skillFiles.keys()]);
  return { ...info, exists: (await childEntry(await skillsRoot(), name)) !== null };
}

export type NewSkillFile = { path: string; text: string } | { path: string; source: storage.File };

export async function createSkill(name: string, description: string, instructions: string, files: NewSkillFile[]): Promise<SkillInfo> {
  if (!NAME_PATTERN.test(name)) throw new Error(`The skill name ${name} may contain only lowercase letters, numbers and hyphens, up to 64 characters.`);
  const summary = description.replace(/\s+/g, " ").trim();
  if (!summary) throw new Error("The skill needs a description.");
  const paths = files.map((file) => safeSegments(file.path).join("/"));
  if (paths.includes(SKILL_FILE)) throw new Error(`${SKILL_FILE} is written from instructions and cannot be given as a file.`);
  const duplicate = paths.find((path, index) => paths.indexOf(path) !== index);
  if (duplicate) throw new Error(`The file ${duplicate} is given more than once.`);
  const root = await skillsRoot();
  if (await childEntry(root, name)) throw new Error(`A skill named ${name} is already installed.`);
  const skillText = `---\nname: ${name}\ndescription: ${summary}\n---\n\n${instructions.trim()}\n`;
  const folder = await root.createFolder(name);
  try {
    await (await folder.createFile(SKILL_FILE)).write(skillText, { format: uxp.storage.formats.utf8 });
    for (const [index, file] of files.entries()) {
      const segments = paths[index]!.split("/");
      let target = folder;
      for (const segment of segments.slice(0, -1)) target = await childFolder(target, segment);
      const fileName = segments[segments.length - 1]!;
      if ("text" in file) await (await target.createFile(fileName, { overwrite: true })).write(file.text, { format: uxp.storage.formats.utf8 });
      else await copyFile(file.source, target, fileName);
    }
  } catch (error) {
    await removeEntry(folder);
    throw error;
  }
  return describe(name, skillText, [SKILL_FILE, ...paths]);
}

async function writeArchiveFiles(folder: storage.Folder, files: Map<string, Uint8Array>): Promise<void> {
  for (const [path, data] of files) {
    const segments = path.split("/");
    let target = folder;
    for (const segment of segments.slice(0, -1)) target = await childFolder(target, segment);
    const file = await target.createFile(segments[segments.length - 1]!, { overwrite: true });
    await file.write(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer, { format: uxp.storage.formats.binary });
  }
}

// Writes the files once into a scratch folder, so that a file the disk rejects fails before the installed skill is removed.
async function rehearseInstall(root: storage.Folder, files: Map<string, Uint8Array>): Promise<void> {
  const stale = await childEntry(root, STAGING_FOLDER);
  if (stale) await removeEntry(stale);
  const staging = await root.createFolder(STAGING_FOLDER);
  try {
    await writeArchiveFiles(staging, files);
  } finally {
    await removeEntry(staging);
  }
}

export async function installPendingSkill(): Promise<void> {
  if (!pending) throw new Error("There is no skill waiting to be installed.");
  const { name, files } = pending;
  pending = null;
  const root = await skillsRoot();
  const existing = await childEntry(root, name);
  if (existing) {
    await rehearseInstall(root, files);
    await removeEntry(existing);
  }
  const folder = await root.createFolder(name);
  try {
    await writeArchiveFiles(folder, files);
  } catch (error) {
    await removeEntry(folder);
    throw error;
  }
}

export function discardPendingSkill(): void {
  pending = null;
}

export async function exportSkill(name: string): Promise<boolean> {
  const folder = await skillFolder(name);
  const target = await uxp.storage.localFileSystem.getFileForSaving(`${name}.zip`, { types: ["zip"] });
  if (!target) return false;
  const entries: Record<string, Uint8Array> = {};
  for (const path of await listFiles(folder)) {
    const bytes = (await (await skillFile(name, path)).read({ format: uxp.storage.formats.binary })) as ArrayBuffer;
    entries[`${name}/${path}`] = new Uint8Array(bytes);
  }
  const archive = zipSync(entries);
  await target.write(archive.buffer.slice(archive.byteOffset, archive.byteOffset + archive.byteLength) as ArrayBuffer, { format: uxp.storage.formats.binary });
  return true;
}

export async function deleteSkill(name: string): Promise<void> {
  await removeEntry(await skillFolder(name));
}
