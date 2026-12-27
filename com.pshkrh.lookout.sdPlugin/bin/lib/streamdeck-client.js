"use strict";

function parseLaunchArguments(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("-")) {
      continue;
    }
    args[key.slice(1)] = argv[i + 1];
  }
  return args;
}

function createStreamDeckClient() {
  let socket = null;
  let pluginUUID = "";
  let registerEvent = "";
  const handlers = new Set();

  function send(message) {
    if (!socket || socket.readyState !== 1) {
      return;
    }
    socket.send(JSON.stringify(message));
  }

  return {
    connect() {
      const launchArgs = parseLaunchArguments(process.argv.slice(2));
      const port = launchArgs.port;
      pluginUUID = launchArgs.pluginUUID || "";
      registerEvent = launchArgs.registerEvent || "registerPlugin";

      if (!port) {
        throw new Error("Stream Deck port argument was not provided.");
      }

      const WebSocketImpl = globalThis.WebSocket;
      if (!WebSocketImpl) {
        throw new Error("Global WebSocket is not available (requires Node 22+).");
      }

      socket = new WebSocketImpl(`ws://127.0.0.1:${port}`);

      socket.addEventListener("open", () => {
        send({ event: registerEvent, uuid: pluginUUID });
      });

      socket.addEventListener("message", (event) => {
        let data;
        try {
          data = JSON.parse(event.data);
        } catch {
          return;
        }
        for (const handler of handlers) {
          handler(data);
        }
      });

      socket.addEventListener("error", () => {
        // Host manages relaunch.
      });
    },
    onEvent(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    setImage(context, imageDataUrl) {
      send({
        event: "setImage",
        context,
        payload: {
          image: imageDataUrl,
          target: 0,
          state: 0,
        },
      });
    },
    setTitle(context, title) {
      send({
        event: "setTitle",
        context,
        payload: {
          title: title || "",
          target: 0,
        },
      });
    },
    setSettings(context, settings) {
      send({
        event: "setSettings",
        context,
        payload: settings,
      });
    },
    logMessage(message) {
      send({
        event: "logMessage",
        payload: { message: `[Lookout] ${message}` },
      });
    },
  };
}

module.exports = { createStreamDeckClient };
