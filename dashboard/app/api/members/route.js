import { pass } from "../../../lib/worker.js";

export const dynamic = "force-dynamic";
export const GET = pass("GET", "/members");
export const PUT = pass("PUT", "/members");
export const DELETE = pass("DELETE", "/members");
