import type React from "react";

/**
 * Pages made to be printed: no menu and no colours of the console, only sheets of paper. On the
 * screen they lie on a grey desk; on paper nothing is left of that.
 */
export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return (
    <main
      id="main"
      className="min-h-screen bg-default pb-12 text-foreground print:min-h-0 print:bg-snow print:pb-0"
    >
      {/* the margins belong to the paper, so every page has them and not only the first */}
      <style>{`@page { size: A4; margin: 14mm 15mm; }`}</style>
      {children}
    </main>
  );
}
