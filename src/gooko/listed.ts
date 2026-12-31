// What the conversation list says of a conversation beyond its row (`buildConversationInfo`): its background jobs, and
// of Gooko and the assistants their picture, model and open question, of a session its pull request and setup.
import { computeConversationStatus, type StatusInput } from "../attention/status.ts";
import type { ListedExtras } from "../conversation-hooks.ts";
import type { GookoHome } from "../home.ts";
import type { Jobs } from "../jobs/jobs.ts";
import type { ConversationPrSummary } from "../protocol.ts";
import type { SetupTracker } from "../sessions/lifecycle.ts";
import { loadPersonSettings } from "../settings.ts";
import type { ConversationRow } from "../store.ts";
import { hasOwnModel } from "./assistant-profile.ts";
import { prBadgeIn } from "./helpers.ts";
import { identityAvatar } from "./identity.ts";

interface ListedFrom {
  readonly home: GookoHome;
  readonly jobs: Pick<Jobs, "runningCount" | "onlyRunning" | "pendingCount">;
  readonly prCache: ReadonlyMap<string, ConversationPrSummary>;
  readonly setupTrackers: ReadonlyMap<string, SetupTracker>;
  readonly statusInput: (id: string) => StatusInput;
}

/** Where the person put it among their assistants. One made since they last moved any comes after those, the newest last. */
function placeOf(home: GookoHome, { id, userId, createdAt }: ConversationRow): Pick<ListedExtras, "place"> {
  const order = loadPersonSettings(home, userId).assistantOrder;
  if (order.length === 0) return {};
  const at = order.indexOf(id);
  return { place: at === -1 ? order.length + createdAt : at };
}

export function listedExtras(row: ConversationRow, { home, jobs, prCache, setupTrackers, statusInput }: ListedFrom): ListedExtras {
  const runningJobs = jobs.runningCount(row);
  const pendingJobs = jobs.pendingCount(row);
  const runningJob = runningJobs === 1 ? jobs.onlyRunning(row) : undefined;
  const jobsPart = { ...(runningJobs > 0 ? { runningJobs } : {}), ...(runningJob ? { runningJob } : {}), ...(pendingJobs > 0 ? { pendingJobs } : {}) };
  if (row.kind === "session") {
    const pr = prBadgeIn(prCache, row.id);
    const setupStage =
      row.status === "preparing" ? [...(setupTrackers.get(row.id)?.steps.values() ?? [])].find((step) => step.state === "running")?.id : undefined;
    return { ...(pr ? { pr } : {}), ...(setupStage ? { setupStage } : {}), ...jobsPart };
  }
  if (row.kind === "run") return jobsPart;
  return {
    ...jobsPart,
    ...(row.kind === "main" ? identityAvatar(home, row.userId) : undefined),
    ...placeOf(home, row),
    ...(hasOwnModel(home, row) ? { ownModel: true as const } : {}),
    waiting: computeConversationStatus(statusInput(row.id)).phase === "waiting",
  };
}
