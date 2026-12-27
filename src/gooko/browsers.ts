// Every person's own managed browser (docs/multi-user.md §4.5): their profile, logins and lease (src/browser-control.ts),
// and what the shared computer needs to know about the people at it.

import { BrowserController } from "../browser-control.ts";
import { clientError } from "../client-errors.ts";
import type { ComputerPeople } from "../computer-control.ts";
import type { GookoHome } from "../home.ts";
import type { LeaseInfo, LeaseManager } from "../lease.ts";
import { personBrowserDir } from "../people.ts";
import type { AutomationLeaseView } from "../protocol.ts";
import type { Store } from "../store.ts";
import { readIdentity } from "./identity.ts";

export class Browsers {
  readonly #home: GookoHome;
  readonly #store: Store;
  readonly #leases: LeaseManager;
  readonly #browsers = new Map<string, BrowserController>();

  constructor(home: GookoHome, store: Store, leases: LeaseManager) {
    this.#home = home;
    this.#store = store;
    this.#leases = leases;
  }

  /** The managed browser of a person. */
  for(userId: string): BrowserController {
    let browser = this.#browsers.get(userId);
    if (!browser) {
      if (!this.#store.accounts.user(userId)) throw clientError(`Member not found: ${userId}`, `找不到这个成员：${userId}`, "not_found");
      browser = new BrowserController(userId, personBrowserDir(this.#home, userId), this.#leases);
      this.#browsers.set(userId, browser);
    }
    return browser;
  }

  /** What the shared computer needs to know about the people at it (src/computer-control.ts). */
  computerPeople(running: (conversationId: string) => boolean): ComputerPeople {
    const personOf = (id: string) => this.#store.conversation(id)?.userId ?? "";
    return {
      holderLabel: (holder, waiting) => {
        if (personOf(holder) === personOf(waiting)) return `conversation ${holder}`;
        const user = this.#store.accounts.user(personOf(holder));
        return user ? `${readIdentity(this.#home, user.id).name} (${user.name}'s Gooko)` : "someone else";
      },
      beforeCapture: (id) => this.hideAllBut(personOf(id)),
      foreignPids: (id) => this.pidsOfOthers(personOf(id)),
      running,
      sessionLabel: (id) => {
        const row = this.#store.conversation(id);
        const person = this.#store.accounts.user(row?.userId ?? "")?.name ?? "";
        const title = row?.kind === "main" ? readIdentity(this.#home, row.userId).name : (row?.title ?? id);
        return person ? `${person} · ${title}` : title;
      },
    };
  }

  /** Hides every managed Chrome but this person's, before their screen is captured. */
  async hideAllBut(userId: string): Promise<void> {
    await Promise.all(this.#others(userId).map((browser) => browser.hide()));
  }

  /** Every managed Chrome but this person's: never acted on for them. */
  async pidsOfOthers(userId: string): Promise<Set<number>> {
    const pids = await Promise.all(this.#others(userId).map((browser) => browser.pid()));
    return new Set(pids.filter((pid) => pid !== undefined));
  }

  /** The browsers a Gooko that crashed left running. */
  async adoptLeft(): Promise<void> {
    await Promise.allSettled(this.#store.accounts.listUsers().map((user) => this.for(user.id).adoptLeft()));
  }

  async stop(): Promise<void> {
    await Promise.allSettled([...this.#browsers.values()].map((browser) => browser.stop()));
  }

  #others(userId: string): BrowserController[] {
    return this.#store.accounts
      .listUsers()
      .filter((u) => u.id !== userId)
      .map((u) => this.for(u.id));
  }
}

/** A lease as `viewer` sees it: their own conversation by title, someone else's only by whose it is. */
export function leaseView(store: Store, lease: LeaseInfo | undefined, viewer: string): AutomationLeaseView | undefined {
  if (!lease) return undefined;
  const conv = store.conversation(lease.holder);
  if (conv && conv.userId !== viewer) return { holder: "", holderTitle: store.accounts.user(conv.userId)?.name ?? "", expiresAt: lease.expiresAt };
  return { holder: lease.holder, holderTitle: conv?.title, expiresAt: lease.expiresAt };
}
