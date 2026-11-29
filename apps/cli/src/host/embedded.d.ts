// The build writes embedded.generated.ts (git-ignored) with the page's files.
// This lets the source type-check before the first build.
declare module "*/embedded.generated.ts" {
  /** URL path, such as "/index.html", to the file's path inside the binary. */
  export const files: Record<string, string>;
}
