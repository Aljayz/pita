import { hmacSha256Hex } from "./hmac";
import {
  desktopEventsUrl,
  isChangesAvailableMessage,
  wsReconnectDelayMs,
} from "./sync-policy";

/**
 * Authenticated WebSocket listener for desktop "changes_available" events.
 * Signs each handshake with the existing pairing HMAC headers and reconnects
 * with exponential backoff while the desktop is unreachable.
 */

type ReactNativeWebSocketCtor = new (
  uri: string,
  protocols?: string | string[] | null,
  options?: { headers?: Record<string, string> } | null,
) => WebSocket;

export interface DesktopEventsOptions {
  baseUrl: string;
  deviceId: string;
  pairingSecret: string;
  onChangesAvailable: () => void;
  onConnected: () => void;
  onDisconnected: () => void;
}

export interface DesktopEventsHandle {
  close(): void;
}

export function connectDesktopEvents(options: DesktopEventsOptions): DesktopEventsHandle {
  let closed = false;
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let attempts = 0;
  let connected = false;
  let connecting = false;

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    const delay = wsReconnectDelayMs(attempts);
    attempts += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void open();
    }, delay);
  };

  const dropSocket = (ws: WebSocket) => {
    if (socket !== ws) return;
    socket = null;
    connecting = false;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      // The socket may already be closed.
    }
    if (connected) {
      connected = false;
      options.onDisconnected();
    }
    scheduleReconnect();
  };

  const open = async (): Promise<void> => {
    if (closed || socket || connecting) return;
    connecting = true;

    let headers: Record<string, string>;
    try {
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = await hmacSha256Hex(
        options.pairingSecret,
        `${options.deviceId}\n${timestamp}`,
      );
      headers = {
        "X-Device-Id": options.deviceId,
        "X-Timestamp": timestamp,
        "X-Signature": signature,
      };
    } catch {
      connecting = false;
      scheduleReconnect();
      return;
    }
    if (closed) {
      connecting = false;
      return;
    }

    let url: string;
    try {
      url = desktopEventsUrl(options.baseUrl);
    } catch {
      connecting = false;
      scheduleReconnect();
      return;
    }

    let ws: WebSocket;
    try {
      const Socket = WebSocket as unknown as ReactNativeWebSocketCtor;
      ws = new Socket(url, null, { headers });
    } catch {
      connecting = false;
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (closed || socket !== ws) {
        try {
          ws.close();
        } catch {
          // Ignore close failures on a stale socket.
        }
        return;
      }
      connecting = false;
      connected = true;
      attempts = 0;
      options.onConnected();
    };
    ws.onmessage = (event) => {
      if (closed || socket !== ws) return;
      if (isChangesAvailableMessage(event.data)) {
        options.onChangesAvailable();
      }
    };
    ws.onerror = () => {
      dropSocket(ws);
    };
    ws.onclose = () => {
      dropSocket(ws);
    };
  };

  void open();

  return {
    close() {
      closed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const ws = socket;
      socket = null;
      connecting = false;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          ws.close();
        } catch {
          // Ignore close failures while tearing down.
        }
      }
      if (connected) {
        connected = false;
        options.onDisconnected();
      }
    },
  };
}
