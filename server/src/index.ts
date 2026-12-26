import { loadConfig } from "./config.js";
import { createApp } from "./app.js";

const config = loadConfig();
const { app } = createApp({ config });

const server = app.listen(config.port, config.host, () => {
  const auth = config.token ? "token required" : "no token";
  console.log(`Spark Remote bridge listening on http://${config.host}:${config.port} (${auth})`);
  console.log(`OpenCode target: ${config.opencodeUrl}`);
  if (config.host !== "127.0.0.1" && config.host !== "localhost") {
    console.warn("Warning: bridge is not bound to loopback. Prefer 127.0.0.1 and tailscale serve.");
  }
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
