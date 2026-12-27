// A person's GitHub App at work: its key, sealed in the server's vault (no `secret-get` reads that one), the
// repositories it is installed on, and a one-hour token for one of them, kept sealed until ten minutes before its end.
import { createPrivateKey } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "../atomic-write.ts";
import { openServer, type SealedSecret, sealServer, serverKey } from "../vault/crypto.ts";
import { EnvelopeVault, VaultKey } from "../vault/envelope.ts";
import { type MasterKeyStore, masterKeyStoreFor } from "../vault/master-key.ts";
import { type AppToken, type Fetch, GitHubAppApi, GitHubError } from "./api.ts";
import { appDir, installationFor, readApp, type SavedApp, saveApp } from "./saved.ts";

/** A token this near its end is not handed out: what is started with it may run for a while. */
const RENEW_MS = 10 * 60_000;

type SealedTokens = Record<string, { readonly expiresAt: number; readonly sealed: SealedSecret }>;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class GitHubApp {
  readonly #root: string;
  readonly #userId: string;
  readonly #key: VaultKey;
  readonly #vault: EnvelopeVault;
  readonly #fetch: Fetch | undefined;
  readonly #now: () => number;

  constructor(root: string, userId: string, options: { readonly keys?: MasterKeyStore; readonly fetch?: Fetch; readonly now?: () => number } = {}) {
    this.#root = root;
    this.#userId = userId;
    this.#key = new VaultKey(root, options.keys ?? masterKeyStoreFor(root));
    this.#vault = new EnvelopeVault({ root, userId: "server", scope: "server", key: this.#key });
    this.#fetch = options.fetch;
    this.#now = options.now ?? Date.now;
  }

  get #keyName(): string {
    return `github-app:${this.#userId}`;
  }

  get #tokensFile(): string {
    return join(appDir(this.#root, this.#userId), "tokens.json");
  }

  /** Tries the key with GitHub, then keeps both: an App that does not work changes nothing. */
  async setUp(appId: number, privateKey: string): Promise<SavedApp> {
    try {
      if (createPrivateKey(privateKey).asymmetricKeyType !== "rsa") throw new Error();
    } catch {
      throw new Error("this is not the private key GitHub gives for an App (a .pem file that starts with BEGIN RSA PRIVATE KEY)");
    }
    const app = await this.#look(appId, privateKey);
    this.#vault.set(this.#keyName, privateKey);
    rmSync(this.#tokensFile, { force: true });
    saveApp(this.#root, this.#userId, app);
    return app;
  }

  /** Forgets the App: its person's agents use the person's own sign-in again. */
  remove(): boolean {
    const had = this.#vault.delete(this.#keyName);
    rmSync(appDir(this.#root, this.#userId), { recursive: true, force: true });
    return had;
  }

  /** Asks GitHub again where the App is installed. What it cannot find out leaves the list as it was. */
  async refresh(): Promise<SavedApp> {
    const saved = this.#saved();
    try {
      const app = await this.#look(saved.appId, this.#privateKey());
      saveApp(this.#root, this.#userId, app);
      return app;
    } catch (error) {
      saveApp(this.#root, this.#userId, { ...saved, checkedAt: this.#now(), problem: message(error) });
      throw error;
    }
  }

  /** A token for a repository; undefined where the App is not installed (any more). */
  async tokenFor(repo: string): Promise<AppToken | undefined> {
    const saved = this.#saved();
    const at = installationFor(saved, repo);
    if (!at) return undefined;
    const kept = this.#kept(at.repo);
    if (kept && kept.expiresAt - this.#now() > RENEW_MS) return kept;
    let token: AppToken;
    try {
      token = await new GitHubAppApi(saved.appId, this.#privateKey(), this.#fetch).token(at.id, { repositories: [at.repo.split("/")[1]!] });
    } catch (error) {
      if (!(error instanceof GitHubError) || ![403, 404, 422].includes(error.status)) throw error;
      // Taken off the repository, or suspended. When GitHub still lists it, the refusal is about something else.
      if (installationFor(await this.refresh(), repo)) throw error;
      return undefined;
    }
    this.#keep(at.repo, token);
    return token;
  }

  /** GitHub refused the token: the next command gets a new one. */
  forget(repo: string): void {
    const { [repo]: _gone, ...rest } = this.#tokens();
    this.#writeTokens(rest);
  }

  dispose(): void {
    this.#key.dispose();
  }

  #saved(): SavedApp {
    const app = readApp(this.#root, this.#userId);
    if (!app) throw new Error("no GitHub App is set up");
    return app;
  }

  #privateKey(): string {
    const key = this.#vault.get(this.#keyName);
    if (!key) throw new Error("the GitHub App's private key is not saved here any more; set the App up again");
    return key;
  }

  async #look(appId: number, privateKey: string): Promise<SavedApp> {
    const api = new GitHubAppApi(appId, privateKey, this.#fetch);
    const { slug, url } = await api.app();
    const installations: SavedApp["installations"][number][] = [];
    let botId = 0;
    for (const { id, permissions } of await api.installations()) {
      const { token } = await api.token(id, { permissions: { metadata: "read" } });
      botId ||= await api.botId(slug, token);
      installations.push({ id, permissions, repositories: await api.repositories(token) });
    }
    return { appId, slug, botId, url, installations, checkedAt: this.#now() };
  }

  #tokens(): SealedTokens {
    try {
      return JSON.parse(readFileSync(this.#tokensFile, "utf8")) as SealedTokens;
    } catch {
      return {};
    }
  }

  /** Another command may write at the same time: the loser's token is asked for again, nothing more. */
  #writeTokens(tokens: SealedTokens): void {
    writeFileAtomic(this.#tokensFile, `${JSON.stringify(tokens)}\n`, 0o600);
  }

  /** The key the vault's file is sealed with, which the tokens are sealed with too. */
  #withKey<T>(use: (key: Buffer) => T): T {
    const file = this.#vault.file();
    const key = serverKey(this.#key.read(file?.keyVersion ?? 1, file?.keyId));
    try {
      return use(key);
    } finally {
      key.fill(0);
    }
  }

  #kept(repo: string): AppToken | undefined {
    const entry = this.#tokens()[repo];
    if (!entry) return undefined;
    try {
      return { token: this.#withKey((key) => openServer(key, `${this.#keyName}:${repo}`, entry.sealed)), expiresAt: entry.expiresAt };
    } catch {
      return undefined; // sealed under a key since changed
    }
  }

  #keep(repo: string, token: AppToken): void {
    const now = this.#now();
    const live = Object.fromEntries(Object.entries(this.#tokens()).filter(([, one]) => one.expiresAt > now));
    const sealed = this.#withKey((key) => sealServer(key, `${this.#keyName}:${repo}`, token.token, now));
    this.#writeTokens({ ...live, [repo]: { expiresAt: token.expiresAt, sealed } });
  }
}

/** The permissions the assistants' everyday work needs, and those that only take something away when missing. */
const WANTED: Readonly<Record<string, "read" | "write">> = {
  contents: "write",
  pull_requests: "write",
  issues: "write",
  workflows: "write",
  actions: "read",
  checks: "read",
  statuses: "read",
};

/** What of that an App lacks somewhere it is installed, as GitHub's settings name it. */
export function missingPermissions(app: SavedApp): string[] {
  const lacks = ([name, level]: [string, string]) =>
    app.installations.some(({ permissions }) => (level === "write" ? permissions[name] !== "write" : !permissions[name]));
  return Object.entries(WANTED)
    .filter(lacks)
    .map(([name, level]) => `${name.replaceAll("_", " ")}: ${level === "write" ? "read and write" : "read"}`);
}
