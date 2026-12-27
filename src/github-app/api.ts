// The few requests a GitHub App makes for itself: who it is, where it is installed, and a token for one of its
// repositories (https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app).
import { createPrivateKey, sign } from "node:crypto";

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;
const PAGE = 100;

/** An answer that is not the one asked for. Its message has GitHub's words and never what was sent. */
export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface AppToken {
  readonly token: string;
  readonly expiresAt: number;
}

export interface Installation {
  readonly id: number;
  readonly account: string;
  readonly permissions: Readonly<Record<string, string>>;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The proof that a request comes from the App: signed with its key, for nine minutes (GitHub takes ten), a clock a minute ahead allowed for. */
export function appJwt(appId: number, privateKey: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const text = `${base64url({ alg: "RS256", typ: "JWT" })}.${base64url({ iat: seconds - 60, exp: seconds + 540, iss: String(appId) })}`;
  return `${text}.${sign("sha256", Buffer.from(text), createPrivateKey(privateKey)).toString("base64url")}`;
}

export class GitHubAppApi {
  readonly #appId: number;
  readonly #key: string;
  readonly #fetch: Fetch;

  constructor(appId: number, privateKey: string, request: Fetch = fetch) {
    this.#appId = appId;
    this.#key = privateKey;
    this.#fetch = request;
  }

  async #ask<T>(path: string, options: { readonly token?: string; readonly body?: object } = {}): Promise<T> {
    let response: Response;
    try {
      response = await this.#fetch(`${API}${path}`, {
        method: options.body ? "POST" : "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${options.token ?? appJwt(this.#appId, this.#key)}`,
          "user-agent": "gooko",
          "x-github-api-version": "2022-11-28",
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name;
      throw new GitHubError(0, `GitHub cannot be reached (${cause})`);
    }
    if (response.ok) return (await response.json()) as T;
    const said = await response.json().then(
      (body) => (body as { message?: string }).message ?? "",
      () => "",
    );
    throw new GitHubError(response.status, `GitHub answered ${response.status}${said ? `: ${said}` : ""}`);
  }

  async app(): Promise<{ readonly slug: string; readonly url: string }> {
    const { slug, html_url } = await this.#ask<{ slug: string; html_url: string }>("/app");
    return { slug, url: html_url };
  }

  /** Where it is installed and not suspended. */
  async installations(): Promise<Installation[]> {
    const all = await this.#ask<{ id: number; account: { login: string } | null; permissions: Record<string, string>; suspended_at: string | null }[]>(
      `/app/installations?per_page=${PAGE}`,
    );
    return all.filter((one) => !one.suspended_at).map(({ id, account, permissions }) => ({ id, account: account?.login ?? "", permissions }));
  }

  /** A token of an installation: for one of its repositories, or for looking only (`metadata`). */
  async token(
    installation: number,
    what: { readonly repositories: readonly string[] } | { readonly permissions: { readonly metadata: "read" } },
  ): Promise<AppToken> {
    const { token, expires_at } = await this.#ask<{ token: string; expires_at: string }>(`/app/installations/${installation}/access_tokens`, { body: what });
    return { token, expiresAt: Date.parse(expires_at) };
  }

  async repositories(token: string): Promise<string[]> {
    const names: string[] = [];
    for (let page = 1; ; page++) {
      const { total_count, repositories } = await this.#ask<{ total_count: number; repositories: { full_name: string }[] }>(
        `/installation/repositories?per_page=${PAGE}&page=${page}`,
        { token },
      );
      names.push(...repositories.map((one) => one.full_name));
      if (repositories.length === 0 || names.length >= total_count) return names;
    }
  }

  /** The id of the App's own account, which its commits' address starts with. */
  async botId(slug: string, token: string): Promise<number> {
    return (await this.#ask<{ id: number }>(`/users/${encodeURIComponent(`${slug}[bot]`)}`, { token })).id;
  }
}
