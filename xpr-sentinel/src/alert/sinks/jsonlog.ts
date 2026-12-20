import type { AlertSink } from "./types";
import type { AlertPayload } from "../payload";
import { redact } from "../../util/logger";

/** Structured JSON alert line to stdout. */
export class JsonLogSink implements AlertSink {
  name = "jsonlog";
  async send(p: AlertPayload): Promise<void> {
    const rec = { kind: "alert", ...(redact(p) as Record<string, unknown>) };
    process.stdout.write(JSON.stringify(rec) + "\n");
  }
}
