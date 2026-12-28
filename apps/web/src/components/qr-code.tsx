import { qrPath } from "@pms/core";
import { cn } from "@/components/ui/cn";

/** An address for the camera of a phone: black on white with its light border, wherever it stands. */
export function QrCode({
  text,
  label,
  className,
}: {
  text: string;
  label: string;
  className?: string;
}) {
  const { size, path } = qrPath(text);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${String(size)} ${String(size)}`}
      shapeRendering="crispEdges"
      className={cn("block bg-white", className)}
      data-testid="qr-code"
      data-text={text}
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
