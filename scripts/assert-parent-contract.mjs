import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const MARKER = "<!-- WORKER_PLAYBOOK_START -->";

export function validateParentContract(text) {
  const markerIndex = text.lastIndexOf(MARKER);
  if (markerIndex < 0) throw new Error("missing worker playbook marker");
  const parent = text.slice(0, markerIndex);

  for (const required of [
    "HARD GATE",
    "spawn_agent",
    "wait_agent",
    "doubao_video_worker",
    "One worker per task",
    "Reuse existing conversation",
    "Never fall back",
  ]) {
    if (!parent.includes(required)) throw new Error(`missing parent contract token: ${required}`);
  }

  for (const forbidden of [
    /await\s+getIab\s*\(/,
    /runVideoTasks\s*\(/,
    /tabs\.new\s*\(/,
    /await\s+node_repl/,
  ]) {
    if (forbidden.test(parent)) throw new Error(`parent contract contains browser execution: ${forbidden}`);
  }

  return true;
}

const skillPath = join(dirname(fileURLToPath(import.meta.url)), "..", "SKILL.md");
validateParentContract(readFileSync(skillPath, "utf8"));

if (process.argv.includes("--self-test")) {
  const badContract = [
    "HARD GATE spawn_agent wait_agent doubao_video_worker One worker per task Reuse existing conversation Never fall back",
    "await getIab()",
    "runVideoTasks(iab, tasks)",
    MARKER,
  ].join("\n");

  let rejected = false;
  try {
    validateParentContract(badContract);
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error("self-test failed: direct browser execution was accepted");
}

console.log("parent contract ok");
