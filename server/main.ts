import { join, resolve } from "node:path";
import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Bridge, IdentityBridge } from "./ghostly/bridge.ts";
import { ManagedDaemon } from "./ghostly/daemon.ts";
import { Metrics } from "./metrics.ts";
import { RelayServer } from "./relay.ts";
import { RelayStatus } from "./standing.ts";
import { openDb, Settings } from "./state.ts";

const config = loadConfig();
const db = openDb(join(config.dataDir, "tidal.db"));
const settings = new Settings(db);
const metrics = new Metrics(db);
const bridge = new Bridge();
for (const identity of config.ghostly.identities) {
  const daemon = new ManagedDaemon({ bin: config.ghostly.bin, home: config.ghostly.home, profile: identity.profile });
  bridge.add(new IdentityBridge(identity.id, daemon, settings));
}

// The relay socket for NanoClaw (spec Q8): only when some identity is relayed.
const relayed = new Set(config.ghostly.identities.filter((i) => i.relay).map((i) => i.id));
const relay = relayed.size ? new RelayServer(bridge, relayed, config.relay.socket, metrics) : null;

// The lights from relay traffic (0.3.1 Q1): down while an agent's relay subscription is closed; working from its chat.
const status = new RelayStatus(config.standing.agents, relayed);
relay?.on("subscription", (identity: string, up: boolean) => status.subscription(identity, up));

const app = await buildApp({ config, db, bridge, metrics, status, webDir: resolve(import.meta.dirname, "../web/dist"), logger: true });

// Weekly note (D55): checked hourly, written once a week.
const WEEK = 7 * 24 * 3600 * 1000;
const weekly = setInterval(() => {
  const last = settings.get<number>("metrics.lastNote") ?? 0;
  if (Date.now() - last < WEEK) return;
  const file = metrics.writeWeeklyNote(config.metrics.noteDir, Date.now(), config.standing.identity);
  settings.set("metrics.lastNote", Date.now());
  app.log.info({ file }, "weekly metrics note written");
}, 3600 * 1000);
if (!settings.get<number>("metrics.lastNote")) settings.set("metrics.lastNote", Date.now());

let stopping = false;
const shutdown = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  app.log.info({ signal }, "stopping");
  clearInterval(weekly);
  await relay?.close();
  await app.close();
  await bridge.stop();
  db.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

await app.listen({ host: config.host, port: config.port });
await bridge.start();
if (relay) {
  await relay.listen();
  app.log.info({ socket: relay.path, identities: [...relayed] }, "relay listening");
}
