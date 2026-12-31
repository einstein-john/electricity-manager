import { pass } from "../../../lib/worker.js";

// POST shows an invitation, PUT accepts it.
export const POST = pass("POST", "/join");
export const PUT = pass("PUT", "/join");
