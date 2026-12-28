import { manifest } from "../../lib/manifest.js";

export const dynamic = "force-static";
export const GET = () => manifest("light");
