// The scoped fork still publishes declarations under the upstream "domino" name.
declare module "@mixmark-io/domino" {
  export function createDocument(html?: string, force?: boolean): Document;
}
