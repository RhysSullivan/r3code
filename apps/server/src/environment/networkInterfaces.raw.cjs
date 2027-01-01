"use strict";
const { networkInterfaces } = require("node:os");
const { parentPort, workerData } = require("node:worker_threads");
let sent;
const look = () => {
  try {
    const interfaces = networkInterfaces();
    const text = JSON.stringify(interfaces);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
    if (text !== sent) parentPort.postMessage(interfaces);
    sent = text;
  } catch {
    // The kernel had no room for the answer just now. The last one still holds.
  }
  setTimeout(look, workerData.everyMs);
};
look();
