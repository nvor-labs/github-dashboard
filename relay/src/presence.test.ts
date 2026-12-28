import { EventEmitter } from "node:events";
import type { connect } from "mqtt";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createHub, QUIET_MS } from "./events.ts";
import { publishPresence, TOPIC } from "./presence.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
});

afterEach(() => {
  vi.useRealTimers();
});

/** Stands in for the client, and keeps what is published through it. */
function fakeBroker() {
  const published: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    connected: false,
    ended: false,
    publish(topic: string, payload: string, options: object, done?: () => void) {
      expect(topic).toBe(TOPIC);
      expect(options).toEqual({ qos: 1, retain: true });
      published.push(payload);
      done?.();
    },
    end() {
      client.ended = true;
    },
  });
  return {
    client,
    published,
    connect: vi.fn(() => client) as unknown as typeof connect,
    up() {
      client.connected = true;
      client.emit("connect");
    },
    down() {
      client.connected = false;
    },
  };
}

test("publishes when a page opens, and once the last one has been gone for a while", () => {
  const broker = fakeBroker();
  const hub = createHub();
  publishPresence({ url: "mqtt://broker", hub, connect: broker.connect });
  vi.advanceTimersByTime(QUIET_MS);
  broker.up();
  expect(broker.published).toEqual(["false"]);

  const first = hub.subscribe(() => {});
  const second = hub.subscribe(() => {});
  expect(broker.published).toEqual(["false", "true"]);

  first();
  second();
  vi.advanceTimersByTime(QUIET_MS - 1);
  expect(broker.published).toEqual(["false", "true"]);
  vi.advanceTimersByTime(1);
  expect(broker.published).toEqual(["false", "true", "false"]);
});

test("a reload publishes nothing", () => {
  const broker = fakeBroker();
  const hub = createHub();
  publishPresence({ url: "mqtt://broker", hub, connect: broker.connect });
  const leave = hub.subscribe(() => {});
  broker.up();

  leave();
  vi.advanceTimersByTime(QUIET_MS / 2);
  hub.subscribe(() => {});
  vi.advanceTimersByTime(QUIET_MS * 2);

  expect(broker.published).toEqual(["true"]);
});

test("says how it is after connecting again, whatever happened meanwhile", () => {
  const broker = fakeBroker();
  const hub = createHub();
  publishPresence({ url: "mqtt://broker", hub, connect: broker.connect });
  hub.subscribe(() => {});
  broker.up();
  broker.down();

  broker.up();

  expect(broker.published).toEqual(["true", "true"]);
});

test("leaves word with the broker that nobody watches, for when the relay is gone", () => {
  const broker = fakeBroker();
  const hub = createHub();
  const closing = new AbortController();
  publishPresence({ url: "mqtt://broker", hub, closing: closing.signal, connect: broker.connect });
  expect(broker.connect).toHaveBeenCalledWith(
    "mqtt://broker",
    expect.objectContaining({ will: { topic: TOPIC, payload: Buffer.from("false"), qos: 1, retain: true } }),
  );
  hub.subscribe(() => {});
  broker.up();

  closing.abort();

  expect(broker.published).toEqual(["true", "false"]);
  expect(broker.client.ended).toBe(true);
});
