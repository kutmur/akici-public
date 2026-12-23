import type { IncomingMessage, ServerResponse } from "node:http";
import { getRequestListener } from "@hono/node-server";
import type { Hono } from "hono";
import type { AppEnv } from "./env";

export type NodeHandler = (req: IncomingMessage, res: ServerResponse, next: () => void) => void;

export function toNodeHandler(app: Pick<Hono<AppEnv>, "fetch">): NodeHandler {
  const listener = getRequestListener(app.fetch);
  return (req, res) => {
    void listener(req, res);
  };
}
