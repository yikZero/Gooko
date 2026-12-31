// A pull request's address, as `gh` and GitHub's pages write it.

const PR_ADDRESS = /^(https?):\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/i;

export interface PrAddress {
  readonly host: string;
  readonly owner: string;
  readonly name: string;
  readonly number: number;
  /** Without what a browser adds (`/files`, `#discussion…`, a query): what `gh` takes. */
  readonly url: string;
}

export function prAddress(url: string): PrAddress | undefined {
  const match = PR_ADDRESS.exec(url.trim());
  if (!match) return undefined;
  const [host = "", owner = "", name = "", number = ""] = match.slice(2);
  return { host, owner, name, number: Number(number), url: `https://${host}/${owner}/${name}/pull/${number}` };
}

/** One key for one pull request, however its address is written: host, repository and number. */
export function prKey(url: string): string {
  const at = prAddress(url);
  return (at ? `${at.host}/${at.owner}/${at.name}/${at.number}` : url.trim()).toLowerCase();
}

export const samePr = (a: string, b: string): boolean => prKey(a) === prKey(b);
