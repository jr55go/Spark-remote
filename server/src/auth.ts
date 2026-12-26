import type { Request, Response, NextFunction } from "express";
import type { BridgeConfig } from "./config.js";

export function extractToken(req: Request): string {
  const header = req.header("authorization") ?? "";
  if (header.toLowerCase().startsWith("bearer ")) {
    return header.slice(7).trim();
  }
  const query = req.query.token;
  if (typeof query === "string") return query.trim();
  return "";
}

export function requireAuth(config: BridgeConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!config.token) {
      next();
      return;
    }
    if (extractToken(req) === config.token) {
      next();
      return;
    }
    res.status(401).json({
      error: "unauthorized",
      message: "Missing or invalid bridge token.",
    });
  };
}
