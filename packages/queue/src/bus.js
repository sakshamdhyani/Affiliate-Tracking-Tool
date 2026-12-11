// "The configuration changed" messages from the API to every click process (release plan v0.4).
export const CONFIG_CHANNEL = 'config:changed';

export function createMemoryBus() {
  const listeners = new Set();
  return {
    publish(message) {
      for (const fn of listeners) fn(message);
    },
    subscribe(fn) {
      listeners.add(fn);
    },
  };
}

/** `publisher` and `subscriber` are two ioredis connections (a subscribing one can do nothing else). */
export function createRedisBus({ publisher, subscriber = null, log = console }) {
  return {
    publish(message) {
      publisher.publish(CONFIG_CHANNEL, JSON.stringify(message)).catch((err) => log.error(`[config] publish failed: ${err.message}`));
    },
    subscribe(fn) {
      subscriber.on('message', (_, raw) => fn(JSON.parse(raw)));
      // Messages sent while disconnected are lost, so reload everything after reconnecting.
      const join = () => {
        subscriber.subscribe(CONFIG_CHANNEL).catch((err) => log.error(`[config] subscribe failed: ${err.message}`));
        fn({ entity: 'all' });
      };
      subscriber.on('ready', join);
      if (subscriber.status === 'ready') join();
    },
  };
}
