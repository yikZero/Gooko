// A turn that is over, without a conversation around it: its head opens and closes as it does in one.
import { useMemo, useState } from "react";
import type { GookoClient } from "../client.ts";
import { TurnWork } from "../components/TurnWork.tsx";
import type { TurnSegment } from "../turnAssembly.ts";
import { foldedTurn, workGroups } from "../turnWork.ts";

export function OverTurn({ client, segments }: { client: GookoClient; segments: readonly TurnSegment[] }) {
  const [open, setOpen] = useState(false);
  const folded = useMemo(() => foldedTurn(workGroups(segments), undefined, false), [segments]);
  return (
    <div data-over-turn="" style={{ width: 640 }}>
      <TurnWork client={client} segments={segments} isWorking={false} folded={folded} durationMs={52_000} open={open} onOpenChange={setOpen} />
    </div>
  );
}
