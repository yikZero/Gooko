// Connecting to another computer: the 6 digits it shows, and mostly nothing else. One nearby that is waiting to be
// paired is found by itself (src/pairing-beacon.ts); only with the digits in and none found, or on request, is there an
// address to type. A pairing link pasted in place of the digits goes on to be confirmed (Onboarding.tsx), as a link
// opened from elsewhere does.
import * as stylex from "@stylexjs/stylex";
import { type FormEvent, useEffect, useEffectEvent, useRef, useState } from "react";
import { StatusText } from "@/components/StatusText";
import { Button } from "@/components/ui/Button";
import { CodeInput } from "@/components/ui/CodeField";
import { TextButton } from "@/components/ui/TextButton";
import { TextField } from "@/components/ui/TextField";
import { IconCheckmark1 } from "@/icons/central";
import { colors, focusRing, fontSize, layout, lineHeight, motion, radii } from "@/theme/tokens.stylex";
import type { FoundServer } from "../../../../../src/pairing-beacon.ts";
import { addressUrl, SHORT_CODE_DIGITS } from "../../../../../src/shared/pairing-text.ts";
import type { GookoClient, SafePairLink, PairByCode as Target } from "../../client.ts";
import { type PlainMessageKey, useT } from "../../i18n.ts";
import { Icon } from "../../icon.tsx";
import { codeRefused, pairingAttempts, pairingErrorMessage, parseClientPairingLink, pathBlocked } from "../../pairing.ts";
import { styles as onboarding } from "../Onboarding.styles.ts";

/** Between two looks around the network. */
const LOOK_AGAIN_MS = 1000;

/** How long a computer nearby may take to be found before a completed 6-digit code opens the address field. */
const FOUND_WITHIN_MS = 2500;
/** How long to stay quiet before gently noting that no computer was found nearby (progressive disclosure). */
const REVEAL_NONE_MS = 8000;
/** Only the Mac app looks around the network (src/pairing-beacon.ts `findServers`). */
const LOOKS_AROUND = /mac/i.test(navigator.platform);

/**
 * The computers nearby waiting to be paired, asked for while the screen shows. `looking` stays true briefly so a fast
 * 6-digit entry waits for mDNS; `quietlyNone` only turns on after a longer pause so the screen doesn't flash negative
 * status on arrival.
 */
function useFoundServers(client: GookoClient): { found: readonly FoundServer[]; looking: boolean; quietlyNone: boolean } {
  const [found, setFound] = useState<readonly FoundServer[]>([]);
  const [looking, setLooking] = useState(LOOKS_AROUND);
  const [quietlyNone, setQuietlyNone] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const patience = setTimeout(() => setLooking(false), FOUND_WITHIN_MS);
    const reveal = LOOKS_AROUND ? setTimeout(() => setQuietlyNone(true), REVEAL_NONE_MS) : undefined;
    const look = async () => {
      const next = await client.findServers().catch(() => []);
      if (gone) return;
      setFound((seen) => (seen.map((s) => s.url).join() === next.map((s) => s.url).join() ? seen : next));
      timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    void look();
    return () => {
      gone = true;
      clearTimeout(timer);
      clearTimeout(patience);
      if (reveal) clearTimeout(reveal);
    };
  }, [client]);
  return { found, looking: looking && found.length === 0, quietlyNone: quietlyNone && found.length === 0 };
}

export function PairByCode({
  client,
  busy,
  clipLink,
  onPair,
  onLink,
}: {
  client: GookoClient;
  busy: boolean;
  /** A pairing link on the clipboard. */
  clipLink?: SafePairLink;
  onPair: (target: Target) => Promise<void>;
  onLink: (link: string) => void;
}) {
  const t = useT();
  const { found, looking, quietlyNone } = useFoundServers(client);
  const [digits, setDigits] = useState("");
  const [picked, setPicked] = useState<string>();
  /** What was typed for an address; undefined while a computer nearby is chosen instead. */
  const [typed, setTyped] = useState<string>();
  /** True when completing 6 digits opened the address box because no nearby computer was discovered. */
  const [autoAddress, setAutoAddress] = useState(false);
  const [codeError, setCodeError] = useState("");
  const [addressProblem, setAddressProblem] = useState<PlainMessageKey>();
  const codeInput = useRef<HTMLInputElement>(null);
  /** The digits last tried: they are not tried again unless the person says so. */
  const tried = useRef<string>(undefined);

  // One that is gone from the network is not chosen any more, and with several the person says which.
  const nearby = found.find((server) => server.url === picked) ?? (found.length === 1 ? found[0] : undefined);
  const typing = typed !== undefined || !LOOKS_AROUND;
  const none = found.length === 0 && !looking;
  const chosen = typing ? Boolean(typed?.trim()) : nearby !== undefined;

  useEffect(() => codeInput.current?.focus(), []);

  const typeCode = (code: string) => {
    tried.current = undefined;
    setCodeError("");
    setAddressProblem(undefined);
    setDigits(code);
  };

  /** A pairing link pasted in place of the digits, or something that is neither. */
  const typeOther = (text: string) => {
    const link = parseClientPairingLink(text);
    if (link) return onLink(link.link);
    setCodeError(t(text.trim().startsWith("gooko:") ? "pair.badLink" : "pair.badCode"));
  };

  const connect = async (code: string) => {
    if (busy || code.length !== SHORT_CODE_DIGITS || !chosen) return;
    const url = typing ? addressUrl(typed ?? "") : nearby?.url;
    setCodeError("");
    setAddressProblem(url ? undefined : "pair.badAddress");
    if (!url) return;
    tried.current = code;
    try {
      await onPair({ digits: code, url });
    } catch (reason) {
      // An address that did not answer says why; everything else is about the code.
      const [failed] = pairingAttempts(reason);
      if (failed) return setAddressProblem(failed.why);
      setCodeError(pairingErrorMessage(reason, t));
      if (codeRefused(reason)) setDigits("");
      codeInput.current?.focus();
    }
  };

  // With the digits in before the computer is found or chosen, it connects as soon as it is; with none to find, the
  // address is what is left to say.
  /** The code is in and waits for a computer to be found: said, or it looks as if nothing happened. */
  const searching = looking && digits.length === SHORT_CODE_DIGITS && !codeError;
  const connectNow = useEffectEvent(() => {
    if (busy || typing || digits.length !== SHORT_CODE_DIGITS || tried.current === digits) return;
    if (nearby) void connect(digits);
    else if (none) {
      setAutoAddress(true);
      setTyped("");
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: what it waits for
  useEffect(() => connectNow(), [digits, nearby?.url, none, typing]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void connect(digits);
  };

  const switchTo = (address: string | undefined) => {
    if (address) {
      const link = parseClientPairingLink(address);
      if (link) return onLink(link.link);
    }
    if (address === undefined) setAutoAddress(false);
    setTyped(address);
    setAddressProblem(undefined);
  };

  return (
    <form {...stylex.props(styles.form)} onSubmit={submit}>
      <CodeInput
        ref={codeInput}
        label={t("onboarding.code")}
        digitLabel={(place) => t("onboarding.codeDigit", { place, total: SHORT_CODE_DIGITS })}
        code={digits}
        onCode={typeCode}
        // Nothing is left to say once the computer is known too: it connects by itself, once per code typed in full.
        onComplete={(code) => void connect(code)}
        onOther={typeOther}
        error={codeError}
        readOnly={busy}
      />

      {typing ? (
        <TextField
          size="lg"
          label={t("onboarding.address")}
          value={typed ?? ""}
          onChange={(event) => switchTo(event.target.value)}
          // Being filled in, it stays: a computer found meanwhile does not take its place.
          onFocus={() => setTyped((address) => address ?? "")}
          readOnly={busy}
          autoFocus={typed !== undefined}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder={t("onboarding.addressPlaceholder")}
          error={addressProblem && t(addressProblem)}
          hint={
            found.length > 0 ? (
              <TextButton size="md" disabled={busy} onClick={() => switchTo(undefined)}>
                {t("onboarding.addressNearby")}
              </TextButton>
            ) : (
              t(autoAddress ? "onboarding.addressNoneHint" : "onboarding.addressHint")
            )
          }
        />
      ) : (
        <div {...stylex.props(styles.where)}>
          {busy || searching ? (
            <StatusText tone="muted" dot={false}>
              {t(busy ? "pair.busy" : "onboarding.addressLooking")}
            </StatusText>
          ) : found.length === 1 ? (
            <span {...stylex.props(styles.only)}>
              <Icon icon={IconCheckmark1} size={12} className={stylex.props(styles.tick).className} />
              <span {...stylex.props(styles.name)}>{t("onboarding.addressFound", { name: found[0]!.name })}</span>
            </span>
          ) : found.length > 1 ? (
            <div role="radiogroup" aria-label={t("onboarding.addressPick")} {...stylex.props(styles.several)}>
              {found.map((server) => (
                <label key={server.url} {...stylex.props(styles.server, server === nearby && styles.serverOn)}>
                  <input
                    type="radio"
                    name="nearby"
                    {...stylex.props(styles.radio)}
                    checked={server === nearby}
                    disabled={busy}
                    onChange={() => {
                      setPicked(server.url);
                      setAddressProblem(undefined);
                    }}
                  />
                  <span {...stylex.props(styles.name)}>{server.name}</span>
                  {server === nearby && <Icon icon={IconCheckmark1} size={12} />}
                </label>
              ))}
            </div>
          ) : null}
          <TextButton size="md" disabled={busy} onClick={() => switchTo("")}>
            {t("onboarding.addressByHand")}
          </TextButton>
          {!busy && quietlyNone && (
            <span {...stylex.props(styles.quietNote)}>
              <StatusText tone="muted" dot={false}>
                {t("onboarding.addressNone")}
              </StatusText>
            </span>
          )}
          {addressProblem && (
            <p role="alert" {...stylex.props(styles.problem)}>
              {t(addressProblem)}
            </p>
          )}
        </div>
      )}
      {addressProblem && pathBlocked([{ why: addressProblem }]) && <p {...stylex.props(onboarding.networkTip)}>{t("onboarding.remoteTailscaleTip")}</p>}

      {/* The digits alone go by themselves: there is something to press for an address, and to try again. */}
      {(typing || addressProblem || clipLink || (codeError && digits.length === SHORT_CODE_DIGITS)) && (
        <div data-shot="ob-actions" {...stylex.props(onboarding.actions)}>
          {(typing || addressProblem || codeError) && (
            <Button type="submit" xstyle={[onboarding.cta, styles.wide]} loading={busy} disabled={digits.length !== SHORT_CODE_DIGITS || !chosen}>
              {busy ? t("pair.busy") : t("onboarding.pair")}
            </Button>
          )}
          {clipLink && (
            <Button variant={typing ? "ghost" : "secondary"} xstyle={[onboarding.cta, styles.wide]} disabled={busy} onClick={() => onLink(clipLink.link)}>
              {t("onboarding.useClipboardLink")}
            </Button>
          )}
        </div>
      )}
    </form>
  );
}

const REDUCED_MOTION = "@media (prefers-reduced-motion: reduce)" as const;
const fadeIn = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const styles = stylex.create({
  // All of it as wide as the code (ui/CodeField.tsx), so that there is one right edge.
  form: { display: "flex", flexDirection: "column", gap: 16, width: "100%", maxWidth: 340 },
  wide: { width: "100%" },
  where: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    rowGap: 8,
    // About the code just above it.
    marginTop: -4,
    fontSize: fontSize.body,
    lineHeight: lineHeight.body,
    color: colors.muted,
  },
  quietNote: {
    animationName: { default: fadeIn, [REDUCED_MOTION]: "none" },
    animationDuration: motion.panel,
    animationTimingFunction: layout.ease,
  },
  only: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, color: colors.ink },
  tick: { flex: "none", color: colors.muted },
  name: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  several: { display: "flex", flexDirection: "column", gap: 2, width: "100%", padding: 4, borderRadius: radii.lg, backgroundColor: colors.tray },
  server: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 8,
    height: 32,
    paddingInline: 10,
    borderRadius: radii.md,
    color: { default: colors.text, ":hover": colors.ink },
    outline: { default: null, ":has(:focus-visible)": focusRing.line },
    outlineOffset: focusRing.inside,
  },
  serverOn: { backgroundColor: colors.card, color: colors.strong },
  radio: { position: "absolute", inset: 0, margin: 0, opacity: 0 },
  problem: { width: "100%", margin: 0, color: colors.ink },
});
