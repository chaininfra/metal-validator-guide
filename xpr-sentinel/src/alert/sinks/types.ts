import type { AlertPayload } from "../payload";

export interface AlertSink {
  name: string;
  send(payload: AlertPayload): Promise<void>;
}
