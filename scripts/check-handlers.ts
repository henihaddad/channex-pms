/**
 * Unwrapped-handler build check (spec 14 §14.3 C2, spec 02 RBAC-1).
 *
 * Every export of app/**\/route.ts must be `withPermission.route(...)` or `publicRoute(...)`.
 * Every export of a `'use server'` file must be `withPermission(...)`, `publicAction(...)` or
 * `withGuestSession(...)`; server files must be named *.actions.ts; inline `'use server'`
 * directives inside functions are errors. A `redirect()` inside a `withPermission(...)` handler is
 * one too: it throws, and the wrapper rolls back whatever the handler has written. So is an action
 * that moves money or closes the account and does not say what to answer when the password has to be
 * typed again. Emits handlers.manifest.json for the isolation suites.
 */
import { writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { Node, Project, SyntaxKind, type SourceFile } from "ts-morph";

const webRoot = resolve(import.meta.dirname, "../apps/web");
const project = new Project({
  tsConfigFilePath: resolve(webRoot, "tsconfig.json"),
  skipAddingFilesFromTsConfig: true,
});
project.addSourceFilesAtPaths([resolve(webRoot, "src/**/*.ts"), resolve(webRoot, "src/**/*.tsx")]);

const ROUTE_WRAPPERS = new Set(["withPermission.route", "publicRoute", "withOperator.route"]);
const ACTION_WRAPPERS = new Set([
  "withPermission",
  "withPermission.outside",
  "publicAction",
  "withGuestSession",
  "withGuestSession.outside",
  "withOperator",
]);
const ROUTE_CONFIG_EXPORTS = new Set([
  "dynamic",
  "runtime",
  "revalidate",
  "maxDuration",
  "preferredRegion",
  "fetchCache",
  "dynamicParams",
]);
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

interface ManifestEntry {
  file: string;
  export: string;
  kind: "route" | "action";
  wrapper: string;
  permission?: string;
  publicReason?: string;
  scope?: string;
  /** Answers people whose right covers their own rows only (spec 02 RBAC-10). */
  ownRows?: true;
}

/**
 * Every handler that opens for a right to own rows only, and what keeps it to those rows (RBAC-10).
 * `ownRows` is a promise the wrapper cannot check, so a new one is a decision: read its query, then
 * write the reason here.
 */
const THEIRS = "the cleans and repairs whose assignee is the caller";
const PHOTOS = "the photos of the cleans whose assignee is the caller, and those the caller took";
const PORTAL = "the places in the owner record linked to this login (portalOwner)";
const TOLD = "what the caller was told, their devices and choices: every query names the caller";
const OWN_ROWS = new Map([
  ["src/app/api/v1/cleaner/day/route.ts#GET", THEIRS],
  ["src/app/api/v1/cleaner/repairs/route.ts#GET", THEIRS],
  ["src/app/api/v1/cleaner/repairs/[id]/route.ts#PATCH", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/route.ts#PATCH", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/ticks/route.ts#PUT", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/problems/route.ts#POST", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/code/route.ts#POST", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/photos/route.ts#POST", THEIRS],
  ["src/app/api/v1/cleaner/tasks/[id]/photos/[photo]/route.ts#DELETE", THEIRS],
  ["src/app/cleaner/[key]/calendar.ics/route.ts#GET", THEIRS],
  ["src/app/api/v1/cleaner/photos/[id]/route.ts#GET", PHOTOS],
  ["src/app/cleaner/[key]/photos/[id]/route.ts#GET", PHOTOS],
  ["src/app/api/v1/cleaner/repairs/photos/[id]/route.ts#GET", THEIRS],
  ["src/app/cleaner/[key]/repairs/photos/[id]/route.ts#GET", THEIRS],
  ["src/app/api/v1/notices/route.ts#GET", TOLD],
  ["src/app/api/v1/notices/look/route.ts#POST", TOLD],
  ["src/app/api/v1/notices/seen/route.ts#POST", TOLD],
  ["src/app/api/v1/notices/devices/route.ts#GET", TOLD],
  ["src/app/api/v1/notices/devices/route.ts#POST", TOLD],
  ["src/app/api/v1/notices/devices/[id]/route.ts#DELETE", TOLD],
  ["src/app/n/route.ts#GET", TOLD],
  ["src/app/n/[id]/route.ts#GET", TOLD],
  ["src/app/n/settings/route.ts#GET", TOLD],
  ["src/app/cleaner/[key]/n/route.ts#GET", TOLD],
  ["src/app/cleaner/[key]/n/[id]/route.ts#GET", TOLD],
  ["src/app/cleaner/[key]/n/settings/route.ts#GET", TOLD],
  [
    "src/app/cleaner/[key]/app.webmanifest/route.ts#GET",
    "the name of the company of the link it was asked with",
  ],
]);
const OWN_ROWS_FILES = new Map([
  ["src/app/(owner)/owner/portal.actions.ts", PORTAL],
  ["src/app/notices.actions.ts", TOLD],
]);

/**
 * Rights that move money or say how it moves, and the one that closes the account: they want the
 * password again (spec 02 §2.6). Their actions answer with `passwordNeeded` and the page asks for it
 * in place: sent to a page of its own and back, a person takes a payout that never left for one that
 * did. An action that needs none, because it takes nothing away, says `stepUp: false`.
 */
const ASKS_IN_PLACE = new Set([
  "payment:capture",
  "payment:refund",
  "payout:execute",
  "org:delete",
]);

const errors: string[] = [];
const manifest: ManifestEntry[] = [];

function calleeText(init: Node): string | null {
  if (!Node.isCallExpression(init)) return null;
  return init.getExpression().getText();
}

function literalArg(init: Node, index: number): string | undefined {
  if (!Node.isCallExpression(init)) return undefined;
  const arg = init.getArguments()[index];
  return arg && Node.isStringLiteral(arg) ? arg.getLiteralValue() : undefined;
}

/** The value an option is written with, also where the options are shared or spread. */
function written(node: Node | undefined, option: string): Node | undefined {
  if (!node) return undefined;
  if (Node.isAsExpression(node) || Node.isSatisfiesExpression(node))
    return written(node.getExpression(), option);
  if (Node.isIdentifier(node)) {
    const [d] = node.getDefinitionNodes();
    return d && Node.isVariableDeclaration(d) ? written(d.getInitializer(), option) : undefined;
  }
  if (!Node.isObjectLiteralExpression(node)) return undefined;
  // the last one wins, as it does when the program runs
  for (const p of node.getProperties().reverse()) {
    if (Node.isPropertyAssignment(p) && p.getName() === option) return bare(p.getInitializer());
    const spread = Node.isSpreadAssignment(p) ? written(p.getExpression(), option) : undefined;
    if (spread) return spread;
  }
  return undefined;
}
const bare = (node: Node | undefined): Node | undefined =>
  node && Node.isAsExpression(node) ? bare(node.getExpression()) : node;

/** A `redirect(` call in the handler, the last argument of the wrapper. */
function redirectsInside(init: Node): boolean {
  if (!Node.isCallExpression(init)) return false;
  const handler = init.getArguments().at(-1);
  return (
    handler
      ?.getDescendantsOfKind(SyntaxKind.CallExpression)
      .some((c) => c.getExpression().getText() === "redirect") ?? false
  );
}

function hasUseServerDirective(sf: SourceFile): boolean {
  const first = sf.getStatements()[0];
  return (
    !!first &&
    Node.isExpressionStatement(first) &&
    first.getExpression().getText().replace(/['"]/g, "") === "use server"
  );
}

function checkExports(sf: SourceFile, kind: "route" | "action"): void {
  const file = relative(webRoot, sf.getFilePath());
  const wrappers = kind === "route" ? ROUTE_WRAPPERS : ACTION_WRAPPERS;
  for (const [name, decls] of sf.getExportedDeclarations()) {
    if (kind === "route" && ROUTE_CONFIG_EXPORTS.has(name)) continue;
    if (
      kind === "action" &&
      !decls.some((d) => Node.isVariableDeclaration(d) || Node.isFunctionDeclaration(d))
    )
      continue; // types/interfaces
    for (const d of decls) {
      if (Node.isInterfaceDeclaration(d) || Node.isTypeAliasDeclaration(d)) continue;
      if (!Node.isVariableDeclaration(d)) {
        errors.push(
          `${file}: export "${name}" must be a const initialised with ${[...wrappers].join(" | ")}`,
        );
        continue;
      }
      const init = d.getInitializer();
      const callee = init ? calleeText(init) : null;
      if (!init || !callee || !wrappers.has(callee)) {
        errors.push(
          `${file}: export "${name}" is not wrapped (found: ${callee ?? init?.getKindName() ?? "nothing"})`,
        );
        continue;
      }
      if (kind === "route" && !HTTP_METHODS.has(name))
        errors.push(`${file}: unexpected route export "${name}"`);
      const entry: ManifestEntry = { file, export: name, kind, wrapper: callee };
      if (callee === "publicRoute" || callee === "publicAction") {
        const reason = literalArg(init, 0);
        if (!reason) errors.push(`${file}: ${callee} for "${name}" needs a literal reason`);
        else entry.publicReason = reason;
      } else if (callee.startsWith("withPermission")) {
        const permission = literalArg(init, 0);
        if (!permission)
          errors.push(`${file}: withPermission for "${name}" needs a literal permission`);
        else entry.permission = permission;
        const options = Node.isCallExpression(init) ? init.getArguments()[1] : undefined;
        const scope = written(options, "scope");
        if (scope && Node.isStringLiteral(scope)) entry.scope = scope.getLiteralValue();
        if (written(options, "ownRows")) {
          entry.ownRows = true;
          if (!OWN_ROWS.has(`${file}#${name}`) && !OWN_ROWS_FILES.has(file))
            errors.push(
              `${file}: "${name}" opens for a right to own rows only; say in OWN_ROWS what keeps it to them`,
            );
        }
        if (
          kind === "action" &&
          ASKS_IN_PLACE.has(permission ?? "") &&
          !written(options, "passwordNeeded") &&
          written(options, "stepUp")?.getKind() !== SyntaxKind.FalseKeyword
        )
          errors.push(
            `${file}: "${name}" moves money or closes the account; give it passwordNeeded, so that its page asks for the password in place`,
          );
        if (redirectsInside(init))
          errors.push(
            `${file}: "${name}" calls redirect() in its handler, which rolls the action back; return goTo(path) instead`,
          );
      }
      manifest.push(entry);
    }
  }
}

for (const sf of project.getSourceFiles()) {
  const file = relative(webRoot, sf.getFilePath());
  const isRoute = /(^|\/)route\.tsx?$/.test(file);
  const useServer = hasUseServerDirective(sf);
  // inline 'use server' inside a function body anywhere is forbidden
  for (const lit of sf.getDescendantsOfKind(SyntaxKind.StringLiteral)) {
    if (lit.getLiteralValue() !== "use server") continue;
    const stmt = lit.getParentIfKind(SyntaxKind.ExpressionStatement);
    if (stmt && stmt.getParent() !== sf)
      errors.push(`${file}: inline 'use server' directive; move the action to a *.actions.ts file`);
  }
  if (isRoute) checkExports(sf, "route");
  else if (useServer) {
    if (!/\.actions\.ts$/.test(file))
      errors.push(`${file}: 'use server' files must be named *.actions.ts`);
    checkExports(sf, "action");
  }
}

manifest.sort((a, b) => (a.file + a.export).localeCompare(b.file + b.export));
writeFileSync(resolve(webRoot, "handlers.manifest.json"), JSON.stringify(manifest, null, 2) + "\n");

if (errors.length) {
  console.error("check-handlers: unwrapped or malformed handlers:\n  " + errors.join("\n  "));
  process.exit(1);
}
console.log(
  `check-handlers: ${String(manifest.length)} handlers verified (${String(manifest.filter((m) => m.publicReason).length)} public)`,
);
