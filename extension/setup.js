"use strict";

const button = document.querySelector("#connect");
const status = document.querySelector("#status");

function show(message, className = "") {
  status.textContent = message;
  status.className = className;
}

button.addEventListener("click", async () => {
  button.disabled = true;
  show("Starting the native bridge transport…");
  try {
    await chrome.runtime.sendMessage({ type: "bridge_connect" });
    show("Connection requested. The background bridge will reconnect automatically.", "ok");
  } catch (error) {
    show(`The native bridge host did not start: ${error.message}`, "error");
    button.disabled = false;
  }
});
