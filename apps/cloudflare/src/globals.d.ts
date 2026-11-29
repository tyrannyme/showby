// @showby/protocol's client sets `credentials` for browsers. The Workers types
// leave it out of RequestInit, so it is declared here for type checking only.
interface RequestInit<Cf = CfProperties> {
  credentials?: "omit" | "same-origin" | "include";
}
