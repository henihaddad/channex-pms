import { getTranslations } from "next-intl/server";

/** Photos from a clean, small and in a row; each opens as it was taken. */
export async function CleanPhotos({ of }: { of: readonly string[] }) {
  const t = await getTranslations("cleaners.clean");
  if (of.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {of.map((src, i) => (
        <li key={src}>
          <a
            href={src}
            target="_blank"
            rel="noreferrer"
            aria-label={t("photo", { n: i + 1 })}
            className="block overflow-hidden rounded-control border border-border"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- kept in the database, behind a permission */}
            <img
              src={src}
              alt=""
              loading="lazy"
              width={112}
              height={84}
              className="h-21 w-28 bg-default object-cover"
              data-testid="clean-photo"
            />
          </a>
        </li>
      ))}
    </ul>
  );
}
