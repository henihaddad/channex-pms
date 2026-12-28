import { Dots } from "@/components/dots";

/** A person first, and under them the home it is about: one owner or guest often has several rows. */
export function WhoAndWhere({
  who,
  where,
}: {
  who: string;
  where: ReadonlyArray<string | null | undefined>;
}) {
  return (
    <span className="block min-w-0">
      <span className="block">
        <bdi>{who}</bdi>
      </span>
      <span className="block text-xs text-muted">
        <Dots parts={where} />
      </span>
    </span>
  );
}
