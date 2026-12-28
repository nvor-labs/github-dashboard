import { connect as connectToBroker, type MqttClient } from "mqtt";
import { beingWatched, type Hub, QUIET_MS } from "./events.ts";

export const TOPIC = "github-dashboard/watching";
const RECONNECT_MS = 10_000;
/** The broker takes the relay for gone after one and a half times this without a word from it. */
const KEEPALIVE_SECONDS = 20;

/**
 * Publishes whether anybody is watching the dashboard (see `beingWatched` in events.ts) as `true` or `false`, on the
 * MQTT broker at `url`, for other apps such as Devi. The message is retained, so whoever subscribes gets the current one
 * at once and then each change. If the relay goes without a word, the broker publishes `false` in its place.
 *
 * It's best-effort: while the broker can't be reached the relay does without, and tries again every `RECONNECT_MS`.
 */
export function publishPresence(options: {
  url: string;
  hub: Hub;
  closing?: AbortSignal | undefined;
  connect?: typeof connectToBroker;
}): void {
  const { url, hub, closing } = options;
  const message = { qos: 1, retain: true } as const;
  const client: MqttClient = (options.connect ?? connectToBroker)(url, {
    reconnectPeriod: RECONNECT_MS,
    keepalive: KEEPALIVE_SECONDS,
    will: { topic: TOPIC, payload: Buffer.from("false"), ...message },
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let published: boolean | undefined;

  function update() {
    clearTimeout(timer);
    const watching = beingWatched(hub);
    if (client.connected && watching !== published) {
      published = watching;
      client.publish(TOPIC, String(watching), message);
    }
    const idleSince = hub.idleSince();
    if (watching && idleSince !== undefined) {
      // Still counts as watched for a moment, so look again once that is over.
      timer = setTimeout(update, idleSince + QUIET_MS - Date.now());
    }
  }

  client.on("connect", () => {
    // Whatever was published before, the broker may have replaced it since.
    published = undefined;
    update();
  });
  client.on("error", (error) => {
    console.warn(`presence not published: ${"code" in error ? error.code : error.name}`);
  });
  hub.onOccupancy(update);

  closing?.addEventListener("abort", () => {
    clearTimeout(timer);
    if (!client.connected) {
      client.end(true);
      return;
    }
    client.publish(TOPIC, "false", message, () => client.end());
  });
}
