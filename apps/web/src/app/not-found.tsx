import NoSuchPage from "@/components/no-such-page";

export { generateMetadata } from "@/components/no-such-page";

/** An address that belongs to no part of the app, so there is no frame around it. */
export default function NotFound() {
  return (
    <main id="main">
      <NoSuchPage />
    </main>
  );
}
