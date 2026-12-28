import { channelColour, channelName } from "@/lib/channels";

/** A coloured dot and the channel's name, as the property cards and the detail page show them. */
export function ChannelDot({ code, label }: { code: string; label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" data-channel={code}>
      <span
        aria-hidden="true"
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ background: channelColour(code) }}
      />
      {label ?? channelName(code)}
    </span>
  );
}
