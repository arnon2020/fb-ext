"use strict";

const CONSENT_URL = "ws://127.0.0.1:19850/consent";
const button = document.querySelector("#connect");
const status = document.querySelector("#status");

function show(message, className = "") {
  status.textContent = message;
  status.className = className;
}

button.addEventListener("click", () => {
  button.disabled = true;
  show("Waiting for Chrome and the local bridge…");

  const probe = new WebSocket(CONSENT_URL);
  const timeout = setTimeout(() => {
    probe.close();
    show("Could not connect. Start the bridge, check Chrome's Local Network Access setting, then try again.", "error");
    button.disabled = false;
  }, 10000);

  probe.addEventListener("open", async () => {
    clearTimeout(timeout);
    probe.close();
    try {
      await chrome.runtime.sendMessage({ type: "bridge_connect" });
      show("Approved. The background bridge is connecting now.", "ok");
    } catch (error) {
      show(`Loopback was approved, but the background worker did not start: ${error.message}`, "error");
      button.disabled = false;
    }
  }, { once: true });

  probe.addEventListener("error", () => {
    clearTimeout(timeout);
    show("Connection was denied or the bridge is not running. Start it and allow Local Network Access when Chrome asks.", "error");
    button.disabled = false;
  }, { once: true });
});
