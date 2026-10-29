// Repository registry. Application code imports repositories from here, never
// the mongoose models directly (docs/sqlite-migration.md §4).

export * from "./registry.js";
export * from "./indicators.js";
export * from "./indicator-usages.js";
export * from "./deputies.js";
export * from "./courses.js";
export * from "./users.js";
