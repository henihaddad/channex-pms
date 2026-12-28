import type { WayInState } from "@pms/core";
import { Chip, type ChipColor } from "@/components/ui";

const TONE: Record<WayInState, ChipColor> = {
  met: "default",
  told: "success",
  ready: "success",
  not_set: "warning",
  no_room: "warning",
  none: "default",
};

/** Where the way in of a stay stands, in two or three words (`doors.state.*`). */
export function WayInChip({
  state,
  words,
  size = "md",
}: {
  state: WayInState;
  words: string;
  size?: "sm" | "md";
}) {
  return (
    <Chip size={size} color={TONE[state]} data-testid="way-in" data-state={state}>
      {words}
    </Chip>
  );
}
