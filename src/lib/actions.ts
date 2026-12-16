/**
 * Every server action of the app, under the import path the pages and components use (`@/lib/actions`).
 * The actions live in `src/lib/actions/<area>.ts` ("use server" modules); their shared plumbing is `actions/core.ts`.
 * This file only re-exports: add a new action to its area's module, never here.
 */
export * from "./actions/admin";
export * from "./actions/players";
export * from "./actions/challenges";
export * from "./actions/puzzle";
export * from "./actions/games";
export * from "./actions/tournaments";
export * from "./actions/sessions";
