import {useEffect, useState} from "react";
import type {RemoteSmsRecord} from "../shared/internet-remote-assist";

const CONTROLLER_LOCK = "rainfall.remote-assist.controller.v1";
const SMS_CHANNEL = "rainfall.remote-assist.sms.v1";
const DESIRED_DEVICES_KEY = "rainfall.remote-assist.desired-devices.v1";

export type RemoteAssistMessage =
  | {type: "sms"; record: RemoteSmsRecord}
  | {type: "sms-cleared"};

type RemoteAssistListener = (message: RemoteAssistMessage) => void;

class RemoteAssistBroadcast {
  private readonly channel: BroadcastChannel | undefined;
  private readonly listeners = new Set<RemoteAssistListener>();

  constructor() {
    if (typeof BroadcastChannel === "undefined") return;
    this.channel = new BroadcastChannel(SMS_CHANNEL);
    this.channel.onmessage = event => {
      const message = event.data as RemoteAssistMessage | undefined;
      if (!message || (message.type !== "sms" && message.type !== "sms-cleared")) return;
      for (const listener of this.listeners) listener(message);
    };
  }

  post(message: RemoteAssistMessage) {
    this.channel?.postMessage(message);
  }

  subscribe(listener: RemoteAssistListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

export const remoteAssistBroadcast = new RemoteAssistBroadcast();

// Only one browser context owns the phone WebRTC offer. Other tabs stay open as
// SMS/status followers instead of replacing the active controller session.
export function useRemoteControllerLeader(): boolean {
  const [leader, setLeader] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let release: (() => void) | undefined;

    if (typeof navigator === "undefined" || !navigator.locks?.request) {
      setLeader(true);
      return () => {
        cancelled = true;
      };
    }

    const request = navigator.locks.request(CONTROLLER_LOCK, () => new Promise<void>(resolve => {
      if (cancelled) {
        resolve();
        return;
      }
      release = resolve;
      setLeader(true);
    })).catch(() => undefined);

    return () => {
      cancelled = true;
      setLeader(false);
      release?.();
      void request;
    };
  }, []);

  return leader;
}

export function readDesiredRemoteDevices(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(DESIRED_DEVICES_KEY) ?? "[]");
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 20)
      : [];
  } catch {
    return [];
  }
}

export function writeDesiredRemoteDevices(deviceIds: Iterable<string>) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(DESIRED_DEVICES_KEY, JSON.stringify([...new Set(deviceIds)].slice(0, 20)));
  } catch {
    // Storage may be unavailable in private contexts; in-memory reconnect still works.
  }
}
