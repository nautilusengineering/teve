// Copied from vercel/eve@53cecd7e58f1, packages/eve/src/client/stream-version.ts.
// Copyright 2026 Vercel, Inc. Apache-2.0; see src/vendor/eve/LICENSE. teve changed the import paths.
import { EVE_MESSAGE_STREAM_VERSION, EVE_STREAM_VERSION_HEADER } from "../protocol/session-http.js";

export type MessageStreamVersion = typeof EVE_MESSAGE_STREAM_VERSION;

export function readMessageStreamVersion(headers: Headers): MessageStreamVersion {
  const version = headers.get(EVE_STREAM_VERSION_HEADER);
  if (version === EVE_MESSAGE_STREAM_VERSION) return version;
  if (version === null) {
    throw new TypeError(`Missing ${EVE_STREAM_VERSION_HEADER} response header.`);
  }
  throw new TypeError(`Unsupported message stream version: ${version}.`);
}
