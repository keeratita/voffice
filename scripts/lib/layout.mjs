// Compatibility facade: the single pure-TS layout compiler lives under
// client/src/map/compiler/ and is shared by the browser Map Editor and the
// deterministic Node pipeline (no Node-specific runtime needed).

export * from "../../client/src/map/compiler/layout.ts";
