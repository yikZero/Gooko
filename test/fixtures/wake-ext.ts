// Gives a real agent a command that wakes it as the bridge does for what its person is not shown, such as a server of
// tools that is signed in (`gooko-wake`, extensions/gooko-bridge.ts). `args`: what the model is told.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function wakeExtension(pi: ExtensionAPI): void {
  pi.registerCommand("e2e-wake", {
    description: "Wake it with a note nobody is shown (E2E)",
    handler: async (args) => pi.sendMessage({ customType: "gooko-notes", content: args, display: false }, { triggerTurn: true, deliverAs: "followUp" }),
  });
}
