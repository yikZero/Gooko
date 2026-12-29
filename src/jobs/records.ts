// The records of background jobs on disk, each beside its log (src/jobs/jobs.ts), so that the next server finds them.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isConversationId } from "../shared/conversation-ids.ts";
import { exitPath, JOB_ID, recordPath } from "./command.ts";
import type { JobRecord } from "./jobs.ts";

/** A log with no record is of a command the bash tool ran, whose Pi died before it could remove it. */
const KEEP_UNRECORDED_MS = 24 * 60 * 60 * 1000;

/** The jobs recorded in `dir`: only what this server would have written there. */
export function readRecords(dir: string, userId: string, conversation: string): JobRecord[] {
  return safeList(dir).flatMap((name) => {
    if (!name.endsWith(".json")) return [];
    try {
      const job = JSON.parse(readFileSync(join(dir, name), "utf8")) as JobRecord;
      // Its own paths are made again, not taken from the file.
      const fits =
        JOB_ID.test(job.id) &&
        name === `${job.id}.json` &&
        job.userId === userId &&
        job.conversationId === conversation &&
        job.logPath === join(dir, `${job.id}.log`) &&
        (job.pid === undefined ? isConversationId(job.subagent ?? "") : Number.isInteger(job.pid) && job.pid > 1);
      return fits ? [job] : [];
    } catch {
      return []; // cut short by a crash: its command is lost to Gooko
    }
  });
}

export function saveRecord(job: JobRecord): void {
  const path = recordPath(job.logPath);
  writeFileSync(`${path}.tmp`, `${JSON.stringify(job)}\n`);
  renameSync(`${path}.tmp`, path);
}

export function dropUnrecorded(dir: string): void {
  const names = new Set(safeList(dir));
  for (const name of names) {
    const id = /^(job_[0-9a-f]{8})\.(?:log|exit)$/.exec(name)?.[1];
    if (!id || names.has(`${id}.json`)) continue;
    const path = join(dir, name);
    try {
      if (Date.now() - statSync(path).mtimeMs > KEEP_UNRECORDED_MS) rmSync(path, { force: true });
    } catch {
      // gone in the meantime
    }
  }
}

export function exitMtimeMs(logPath: string): number | undefined {
  try {
    return statSync(exitPath(logPath)).mtimeMs;
  } catch {
    return undefined;
  }
}

export function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

export function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function safeList(dir: string): string[] {
  try {
    return existsSync(dir) ? readdirSync(dir) : [];
  } catch {
    return [];
  }
}
