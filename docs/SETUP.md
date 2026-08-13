# Setup

This guide installs FB Control for Linux user-scope Google Chrome. The extension works on the Facebook and Messenger pages where that Chrome profile is already signed in.

## Prerequisites

- Linux. The bundled native-host installer currently supports Linux only.
- Node.js 18 or newer. Node 22/24 also work.
- Google Chrome 147 or newer. The manifest declares `minimum_chrome_version: "147"`.
- A trusted local machine. Any local process can attempt to connect to the loopback client port.
- A Chrome profile signed in to Facebook for live DOM operations.

No `npm install` step is required; the project has no runtime npm dependencies.

## 1. Clone and validate

```bash
git clone https://github.com/arnon2020/fb-ext.git
cd fb-ext
npm run check
```

## 2. Install the Native Messaging host

For stable Google Chrome:

```bash
npm run native:install
```

The installer makes `native/host.js` executable and writes:

```text
~/.config/google-chrome/NativeMessagingHosts/com.fb_control.bridge.json
```

The installed manifest contains the absolute path to `native/host.js` and allowlists extension ID `bbfgcblmbpkmgpihncnajcpbdnpejpfd`.

Other supported browser directory names:

```bash
FB_CONTROL_BROWSER=chromium npm run native:install
FB_CONTROL_BROWSER=google-chrome-for-testing npm run native:install
```

If Chrome uses a nonstandard config root, install into the same root:

```bash
CHROME_CONFIG_HOME=/path/to/config-root npm run native:install
```

To uninstall, use the same environment variables and run:

```bash
npm run native:uninstall
```

## 3. Start the bridge

```bash
npm start
```

Expected output:

```text
FB Control bridge listening on ws://127.0.0.1:19850
```

Keep this process running. A controlled test can change the port with `FB_CONTROL_PORT`, but Chrome's native-host child and the bridge must inherit the same value.

## 4. Load the unpacked extension

1. Open `chrome://extensions` in the Chrome profile that will use Facebook.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select this repository's `extension/` directory.
5. Confirm that Chrome shows **FB Control (Local AI Bridge)** with ID `bbfgcblmbpkmgpihncnajcpbdnpejpfd`.
6. On the setup page, click **Connect**. This stores local bridge consent and starts Native Messaging.
7. Open Facebook and Messenger normally. Refresh pages that were already open before the extension was loaded so their content scripts are injected.

Do not rely on `--load-extension` with stable Chrome 149: that build can ignore the flag. Use the `chrome://extensions` UI.

## 5. Verify health

```bash
curl -i http://127.0.0.1:19850/health
```

Connected response:

```http
HTTP/1.1 200 OK
content-type: application/json

{"ok":true,"extensionConnected":true,"pending":0}
```

The endpoint returns HTTP `503` and `extensionConnected:false` while the service worker/native host is absent.

## 6. Make the first JSON-RPC call

On Node.js 22 or newer, this example asks the extension to open/reuse Facebook and read the visible feed. With Node.js 18–20, use an equivalent originless WebSocket CLI/client; the wire request is identical.

```bash
node - <<'NODE'
const socket = new WebSocket("ws://127.0.0.1:19850/");
socket.onopen = () => socket.send(JSON.stringify({
  jsonrpc: "2.0",
  id: "setup-check",
  method: "read_feed",
  params: { limit: 1 }
}));
socket.onmessage = ({ data }) => {
  console.log(JSON.stringify(JSON.parse(data), null, 2));
  socket.close();
};
socket.onerror = (error) => {
  console.error(error);
  process.exitCode = 1;
};
NODE
```

See [RPC_API.md](RPC_API.md) for every method and its safety classification.

## Troubleshooting

### `Specified native messaging host not found`

- Re-run `npm run native:install` from the repository checkout.
- Inspect the installed JSON and confirm that `path` is absolute and points to executable `native/host.js`.
- Confirm the browser directory matches `FB_CONTROL_BROWSER`.
- A Chrome process launched with a custom `--user-data-dir` may use a different config root for native-host discovery. Install with the matching `CHROME_CONFIG_HOME`; do not copy or mutate a real user profile merely to enable remote debugging.
- Reload the unpacked extension after correcting the host registration.

### Health stays `503` or `extensionConnected:false`

1. Confirm `npm start` is still running and port `19850` is free.
2. Open the extension setup page and click **Connect**.
3. Inspect `chrome://extensions` for service-worker errors.
4. Check that the loaded extension ID is exactly `bbfgcblmbpkmgpihncnajcpbdnpejpfd`.
5. Reinstall the native host if Chrome reports it missing.
6. Refresh Facebook/Messenger tabs after an extension reload.

### Chrome ignores `--load-extension`

Stable Chrome 149 can ignore this command-line flag. Load `extension/` from `chrome://extensions` with Developer mode instead. Do not repeatedly launch new profiles: a new `--user-data-dir` does not contain the signed-in Facebook session.

### RPC returns a content-script timeout

- Confirm the page URL is under `facebook.com` or `messenger.com`.
- Refresh a page that existed before the extension was installed/reloaded.
- Allow the target page to finish rendering and retry once.
- Facebook changes its DOM frequently. If the page is rendered but results remain empty, run the unit suite and update semantic selectors with sanitized fixtures.

### Messenger returns empty chats or messages

The extension only returns visible/rendered DOM. Open Messenger's conversation UI, ensure the desired chat is visible, and retry. Empty arrays do not prove that the account has no chats or history.
