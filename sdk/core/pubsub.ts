import { EventEmitter } from "node:events";

export interface PubSubSubscription {
  unsubscribe(): void;
}

export class PubSubBroker extends EventEmitter {
  private channels = new Map<string, Set<(message: string) => void>>();
  private patterns = new Map<string, Set<(channel: string, message: string) => void>>();

  subscribe(channel: string, listener: (message: string) => void): PubSubSubscription {
    let listeners = this.channels.get(channel);
    if (!listeners) {
      listeners = new Set();
      this.channels.set(channel, listeners);
    }
    listeners.add(listener);
    return { unsubscribe: () => {
      listeners!.delete(listener);
      if (listeners!.size === 0) this.channels.delete(channel);
    } };
  }

  psubscribe(pattern: string, listener: (channel: string, message: string) => void): PubSubSubscription {
    let listeners = this.patterns.get(pattern);
    if (!listeners) {
      listeners = new Set();
      this.patterns.set(pattern, listeners);
    }
    listeners.add(listener);
    return { unsubscribe: () => {
      listeners!.delete(listener);
      if (listeners!.size === 0) this.patterns.delete(pattern);
    } };
  }

  publish(channel: string, message: string): number {
    let receivers = 0;
    for (const listener of this.channels.get(channel) ?? []) {
      listener(message);
      receivers++;
    }
    for (const [pattern, listeners] of this.patterns) {
      if (this.patternMatches(pattern, channel)) {
        for (const listener of listeners) {
          listener(channel, message);
          receivers++;
        }
      }
    }
    return receivers;
  }

  channelsList(pattern = "*"): string[] {
    const matcher = this.glob(pattern);
    return [...this.channels.keys()].filter((channel) => matcher.test(channel));
  }

  numsub(channel: string): number {
    return this.channels.get(channel)?.size ?? 0;
  }

  private patternMatches(pattern: string, value: string): boolean {
    return this.glob(pattern).test(value);
  }

  private glob(pattern: string): RegExp {
    let source = "";
    for (const char of pattern) {
      source += char === "*" ? ".*" : char === "?" ? "." : char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${source}$`);
  }
}
