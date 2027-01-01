// A turn that is over, without a conversation around it: its head opens and closes as it does in one.
import { useState } from "react";
import type { GookoClient } from "../client.ts";
import { TurnWork } from "../components/TurnWork.tsx";
import type { TurnSegment } from "../turnAssembly.ts";

export function OverTurn({ client, segments }: { client: GookoClient; segments: readonly TurnSegment[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ width: 640 }}>
      <TurnWork client={client} segments={segments} hasHead active={false} durationMs={52_000} open={open} onOpenChange={setOpen} />
    </div>
  );
}
