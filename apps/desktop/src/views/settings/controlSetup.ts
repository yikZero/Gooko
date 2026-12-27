// What is still to be done on the host before the browser and the computer can be used. Framework-free so
// `node --test` reads it directly.
import type { AutomationStatusResponse } from "../../../../../src/protocol.ts";
import { CUA_DRIVER_VERSION } from "../../../../../src/shared/cua-driver.ts";

export type ControlStepId = "driver" | "permissions" | "browser";
export interface ControlStep {
  readonly id: ControlStepId;
  readonly done: boolean;
}

type Status = Pick<AutomationStatusResponse, "browser" | "computer"> & { readonly host: { readonly platform: string } };

/** On another system than macOS, the program a part needs and does not have: it is installed on the machine itself, not from Settings. */
export function missingElsewhere({ host, browser, computer }: Status, part: "browser" | "computer"): string | undefined {
  if (host.platform === "darwin") return undefined;
  if (part === "browser") return browser.chrome ? undefined : "Google Chrome";
  return computer.installed && !computer.updateAvailable ? undefined : `cua-driver ${CUA_DRIVER_VERSION}`;
}

/** Only what the switched-on parts want; nothing once all of it is there. */
export function controlSteps({ host, browser, computer }: Status): readonly ControlStep[] {
  // The driver's installer and the permissions are macOS's.
  if (host.platform !== "darwin") return [];
  const { accessibility, screenRecording, error } = computer;
  // It would not start: that is what the page says, not that a permission is missing nobody could read.
  const unread = error !== undefined && accessibility !== false && screenRecording !== false;
  const steps: ControlStep[] = [
    // Nearly everyone has one: the step is there only for who has not.
    ...(browser.settings.enabled && !browser.chrome ? [{ id: "browser" as const, done: false }] : []),
    ...(computer.settings.enabled ? [{ id: "driver" as const, done: computer.installed && !computer.updateAvailable }] : []),
    // Another release of the driver is not asked what macOS allows it.
    ...(computer.settings.enabled && !unread && !computer.updateAvailable
      ? [{ id: "permissions" as const, done: computer.installed && accessibility === true && screenRecording === true }]
      : []),
  ];
  return steps.some((step) => !step.done) ? steps : [];
}
