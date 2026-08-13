# JSON-RPC error codes

Errors use the JSON-RPC 2.0 error shape:

```json
{
  "jsonrpc": "2.0",
  "id": "request-1",
  "error": {
    "code": -32601,
    "message": "Method not found: missing_method"
  }
}
```

`id` is preserved when the request was parsed and contained an ID. Parse errors use `null`.

## Reference

| Code | Meaning | When |
| ---: | --- | --- |
| `-32700` | Parse error | The AI WebSocket client sent malformed JSON. |
| `-32600` | Invalid Request | The JSON-RPC envelope is missing `jsonrpc: "2.0"`, an `id`, or a string `method`. |
| `-32601` | Method not found | The requested method is not present in the service worker routing table. |
| `-32602` | Invalid params | Params are not an object, a required field is missing, a selector/URL is unsafe, text is empty, or explicit consequential-action confirmation is absent. |
| `-32603` | Internal error | An unexpected service-worker exception was not already represented by another JSON-RPC code. |
| `-32000` | Browser extension disconnected | No extension is connected when routing starts, or it disconnects while requests are pending. |
| `-32002` | Page communication failure | The target tab cannot load, the content script never becomes ready, `tabs.sendMessage` fails, or the content action times out. The optional `error.data.detail` contains the browser-side detail. |
| `-32003` | Browser request timed out | The bridge did not receive a response from the extension within 30 seconds. |
| `-32010` | Content action failure | Reserved fallback when a content script returns an error without its own numeric code. Current content-script actions use the more specific codes below. |
| `-32011` | Chat read failure | Messenger could not select the requested visible chat or extract it after the SPA transition. |
| `-32012` | Chat send failure | The chat/composer was unavailable, text was rejected, or Messenger did not acknowledge the send UI action. |
| `-32013` | Chat open failure | The requested chat was absent, ambiguous, or did not finish opening. |
| `-32021` | Group join failure | The confirmed Join control action threw inside the Facebook content script. A normal “control not found” result is returned as data, not this error. |
| `-32022` | Post expansion/read failure | Expanding “See more” or preparing the rendered post failed inside the Facebook content script. |
| `-32023` | Post reaction failure | The exact confirmed reaction control was unavailable or Facebook did not acknowledge it. |
| `-32024` | Post creation failure | The exact confirmed creation target, dialog, editor, or submit control was unavailable, or Facebook did not acknowledge it. |
| `-32025` | Post comment failure | The rendered post did not match the requested URL, its exact comment controls were unavailable, or Facebook did not acknowledge it. |

HTTP/WebSocket policy failures are not JSON-RPC errors: a disallowed WebSocket path/origin receives HTTP `403`, a normal non-WebSocket request other than `/health` receives `426`, and an oversized/invalid frame is closed.

## Examples

### `-32700` malformed JSON

Request bytes:

```text
{"jsonrpc":"2.0",
```

Response:

```json
{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}
```

### `-32600` invalid envelope

```json
{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}
```

### `-32601` unknown method

```json
{"jsonrpc":"2.0","id":3,"error":{"code":-32601,"message":"Method not found: delete_post"}}
```

### `-32602` invalid parameters or missing confirmation

```json
{"jsonrpc":"2.0","id":4,"error":{"code":-32602,"message":"join_group requires explicit params.confirm=true"}}
```

### `-32603` unexpected internal failure

```json
{"jsonrpc":"2.0","id":5,"error":{"code":-32603,"message":"Internal error","data":"unexpected failure"}}
```

### `-32000` extension unavailable

```json
{"jsonrpc":"2.0","id":6,"error":{"code":-32000,"message":"Browser extension is not connected"}}
```

If the connection drops after routing, the message is `Browser extension disconnected` with the same code.

### `-32002` tab or content-script failure

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "error": {
    "code": -32002,
    "message": "Unable to communicate with the page",
    "data": {"detail":"Timed out waiting for the page content script"}
  }
}
```

### `-32003` bridge timeout

```json
{"jsonrpc":"2.0","id":8,"error":{"code":-32003,"message":"Browser request timed out"}}
```

### `-32010` unclassified content failure

```json
{"jsonrpc":"2.0","id":9,"error":{"code":-32010,"message":"Content action failed"}}
```

### `-32011` chat read failure

```json
{"jsonrpc":"2.0","id":10,"error":{"code":-32011,"message":"Conversation not visible in the conversation list: 123"}}
```

### `-32012` send failure

```json
{"jsonrpc":"2.0","id":11,"error":{"code":-32012,"message":"Messenger composer not found; open an individual conversation and retry"}}
```

### `-32013` open-chat failure

```json
{"jsonrpc":"2.0","id":12,"error":{"code":-32013,"message":"Multiple visible conversations are named: Alex; use chat_id"}}
```

### `-32021` group-join content failure

```json
{"jsonrpc":"2.0","id":13,"error":{"code":-32021,"message":"Facebook join interaction failed"}}
```

### `-32022` post-read content failure

```json
{"jsonrpc":"2.0","id":14,"error":{"code":-32022,"message":"Facebook post expansion failed"}}
```
