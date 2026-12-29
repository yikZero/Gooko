// What a link in a reply or a message says when the pointer rests on it: where it leads.

/** Characters one does not see, or that turn the order of those beside them: decoded, they could hide the real address. */
const UNSEEN = /[\p{C}\p{Z}]/u;

function readable(address: string): string {
  try {
    const decoded = decodeURI(address);
    return UNSEEN.test(decoded) ? address : decoded;
  } catch {
    return address;
  }
}

/** The web address behind a link, to be read; undefined for one that is none, or whose text says it already. */
export function linkAddress(href: string | undefined, text: string): string | undefined {
  const url = href && URL.canParse(href) ? new URL(href) : undefined;
  if (!href || !url || !/^https?:$/.test(url.protocol)) return undefined;
  const address = readable(url.href);
  return [href, url.href, address].includes(text.trim()) || `${text.trim()}/` === address ? undefined : address;
}
