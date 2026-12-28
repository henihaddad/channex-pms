import NoAccess from "./no-access";

export { generateMetadata } from "./no-access";

/** Refused on a page that has no frame around it, as the cleaner's on a phone. */
export default function Forbidden() {
  return (
    <main id="main">
      <NoAccess />
    </main>
  );
}
