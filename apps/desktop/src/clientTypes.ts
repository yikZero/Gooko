// Shared protocol re-exports and renderer-side client interfaces for GookoClient.
import type { ConversationInfo, ConversationState, Dock, ProjectedEntry, QueuedMessage, SearchResultKind } from "../../../src/protocol.ts";
import type { NewTaskLink } from "../../../src/shared/gooko-uri.ts";
import { isAnswered, type LiveTurn } from "../../../src/shared/live-turn.ts";

export type {
  AssistantInfo,
  AutomationControlSettings,
  AutomationStatusResponse,
  AvatarSpec,
  ConversationInfo,
  CopyFilesPreview,
  DevicePlatform,
  DiscoveredMcpServer,
  DraftRecord,
  FileInputSpec,
  FileObject,
  HandoffMessage,
  KeepAwakeMode,
  McpExposure,
  McpImportPreview,
  McpOAuthConfig,
  McpProbeServer,
  McpProblem,
  McpRoleScope,
  McpServerConfig,
  McpSignInNotice,
  McpTransport,
  MessageQuote,
  PendingNoteSummary,
  PendingSecretRequest,
  PermanentSecretInfo,
  PrInfo,
  ProjectDetail,
  ProjectFolderDetail,
  ProjectFolderInfo,
  ProjectInfo,
  QueuedMessage,
  QueuedSender,
  QueueMode,
  ScheduleDelivery,
  ScheduleInfo,
  ScheduleRunInfo,
  ScheduleRunStatus,
  SearchConversationHit,
  SearchEntityHit,
  SearchMessageHit,
  SearchResponse,
  SearchResultKind,
  SecretScope,
  SecretsSnapshot,
  SessionCommitInfo,
  SessionDiffFile,
  SessionDiffResponse,
  SessionFolderWorktreeInput,
  SessionRunnerState,
  SessionWorkspace,
  SetupProgress,
  SetupStepId,
  SkillDetail,
  SkillInfo,
  SkillScope,
  TemporarySecretInfo,
  ToolFileItem,
} from "../../../src/protocol.ts";

export interface LocalServerStatus {
  readonly running: boolean;
  readonly launchdInstalled: boolean;
  readonly hasCredential: boolean;
  readonly port: number;
  readonly waitingMount?: string;
  readonly recentLog?: string;
  /** This app carries a server it can set up as the Mac's background service (not over a checkout's). */
  readonly canInstall?: boolean;
  /** How the service here was set up: from this app, or from a checkout (scripts/launchd.sh). */
  readonly install?: "app" | "source";
  /** The app's server is being installed or updated: it cannot be removed meanwhile. */
  readonly updating?: boolean;
  /** Its person turned it off: it stays off, over restarts too, until they turn it on. */
  readonly paused?: boolean;
}

/** A step of setting up the app's server (electron/server-install.ts). */
export type LocalInstallStep = "copying" | "configuring" | "starting";

export interface SafePairLink {
  readonly link: string;
  readonly urls: readonly string[];
  readonly fp: string;
}

/** A short code (src/pairing-code.ts) and the `wss://` address of the server it was read off. */
export interface PairByCode {
  readonly digits: string;
  readonly url: string;
}

export interface UnpairResult {
  readonly revokedOnServer: boolean;
  readonly deviceId?: string;
}

export interface ConversationView {
  readonly loaded: boolean;
  readonly epoch?: number;
  readonly mediaRev?: number;
  readonly fromCache?: boolean;
  readonly anchorHasNewer?: boolean;
  /** What it is, while it is not among the client's `conversations` (a finished task whose folder was put away, a run). */
  readonly info?: ConversationInfo;
  readonly entries: readonly ProjectedEntry[];
  readonly total: number;
  readonly state: ConversationState;
  /** The turn that goes on, as the server has it. */
  readonly turn?: LiveTurn;
  /** What stands over the composer. */
  readonly dock?: Dock;
  /** The person's own messages no agent got, until taken back or dismissed. */
  readonly unsent: readonly QueuedMessage[];
  readonly loadingHistory: boolean;
  /** What Stop was pressed on here (`stoppableIn`); see `isStopping`. */
  readonly stoppedHere?: string;
}

/** Its memory is being organized, in a turn or without one. */
export const isOrganizing = ({ turn }: Pick<ConversationView, "turn">): boolean => turn?.now.is === "organizing";

/** A turn goes on, from the moment its message is taken. Organizing the memory without one is none. */
export const isAtWork = (view: Pick<ConversationView, "turn">): boolean =>
  view.turn !== undefined && !isAnswered(view.turn) && !(isOrganizing(view) && view.turn.id === undefined);

/** What Stop would end: that turn, or something that is none. */
export const stoppableIn = (view: Pick<ConversationView, "turn">): string => (isAtWork(view) ? (view.turn?.id ?? "new") : "");

/** `view`, without a Stop of something that has ended, and with the id of the turn it is of once that has one. */
export function withStopOf(view: ConversationView): ConversationView {
  if (!view.stoppedHere) return view;
  if (!isAtWork(view)) return { ...view, stoppedHere: undefined };
  return view.stoppedHere === "new" && view.turn?.id ? { ...view, stoppedHere: view.turn.id } : view;
}

/** Stop was pressed and what it ends has not ended yet. Said at once where it was pressed, before the server does. */
export const isStopping = (view: ConversationView): boolean => view.turn?.now.is === "stopping" || view.stoppedHere === stoppableIn(view);

export interface SearchRequestParams {
  readonly query: string;
  readonly scope?: "all" | "conversation";
  readonly conversationId?: string;
  readonly kinds?: readonly SearchResultKind[];
  readonly includeArchived?: boolean;
  readonly projectId?: string;
  readonly site?: string;
  readonly role?: "user" | "assistant";
  readonly sinceMs?: number;
  readonly limit?: number;
}

export interface LocalCacheSearchResult {
  readonly query: string;
  readonly tookMs: number;
  readonly messages: readonly {
    readonly conversationId: string;
    readonly seq: number;
    readonly entryId: string;
    readonly role: "user" | "assistant" | "notice";
    readonly timestampMs: number;
    readonly snippet: string;
    readonly highlights: readonly (readonly [number, number])[];
  }[];
  readonly totalMessages?: number;
}

export interface CachedHistorySlice {
  readonly epoch: number;
  readonly total: number;
  readonly mediaRev?: number;
  readonly entries: readonly ProjectedEntry[];
}

export type ConnectionStatus = "unpaired" | "connecting" | "connected" | "offline" | "revoked" | "unauthorized" | "fingerprint" | "no-bridge";

/** No server knows this device (any more): not a connection that is only down. */
export const isUnpaired = (status: ConnectionStatus): boolean =>
  status === "unpaired" || status === "revoked" || status === "unauthorized" || status === "fingerprint";

export interface ConnectionInfo {
  readonly deviceId?: string;
  readonly urls: readonly string[];
  readonly activeUrl?: string;
}

export type CommandResult =
  /** `dropped`: a Stop's answer, the person's own messages that were still waiting and went with it. `givenBack`: the
   * message of a repeated key is with its person again, not in the conversation (see `ack` in src/protocol.ts). */
  | { status: "accepted" | "duplicate"; error?: string; givenBack?: "unsent" | "taken"; dropped?: readonly QueuedMessage[] }
  | { status: "failed" | "unknown"; error: string; unsent?: true; dropped?: readonly QueuedMessage[] };

export interface DesktopDeltaInfo {
  readonly manifestPath: string;
  readonly manifestSha256: string;
  readonly manifestSize: number;
  readonly packPath: string;
  readonly packSize: number;
  readonly blockSize: number;
}

/** A desktop release as the public release feed's latest.json gives it (apps/desktop/electron/public-release.ts). */
export interface DesktopReleaseInfo {
  readonly version: string;
  readonly build: number;
  readonly arch: "arm64" | "x64";
  readonly platform: "darwin";
  readonly sha256: string;
  readonly size: number;
  /** Release notes in English; the fallback for a language `localizedNotes` lacks. */
  readonly notes: string;
  /** The same notes in other languages, by BCP 47 tag (e.g. "zh-CN"). */
  readonly localizedNotes?: Readonly<Record<string, string>>;
  readonly publishedAt: string;
  /** The full archive's https:// address. */
  readonly zipPath: string;
  /** Apple Archive full package (`aa`), preferred over the zip by newer updaters when delta is unavailable. */
  readonly aarPath?: string;
  readonly aarSha256?: string;
  readonly aarSize?: number;
  /** Content-addressed block delta manifest + pack for ~3-5 MB incremental updates against the installed app. */
  readonly delta?: DesktopDeltaInfo;
  readonly dmgPath?: string;
}

export type DesktopUpdatePhase = "idle" | "checking" | "available" | "downloading" | "verifying" | "extracting" | "installing" | "error";

export type DesktopInstallBlockReason = "not_packaged" | "unsupported_platform" | "translocated" | "mounted_volume" | "not_writable";

export interface DesktopUpdateState {
  readonly phase: DesktopUpdatePhase;
  readonly current: {
    readonly version: string;
    readonly build: number;
    readonly arch: "arm64" | "x64";
    readonly platform: string;
  };
  readonly release?: DesktopReleaseInfo;
  readonly available: boolean;
  readonly dismissed: boolean;
  readonly downloadedBytes: number;
  readonly totalBytes: number;
  readonly canInstallInPlace: boolean;
  readonly installBlockReason?: DesktopInstallBlockReason;
  readonly error?: string;
  readonly lastCheckedAt?: number;
}

/** A file of this computer known by its path alone, as one dropped on the Dock icon is. */
export interface LocalFile {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  /** Not known, as a browser says it of a `File`: the server looks into the file. */
  readonly type: "";
}

/** A new task to write into its dialog: a link's words, or files dropped on the Dock icon. */
export interface NewTaskAsk extends NewTaskLink {
  readonly files?: readonly LocalFile[];
}
