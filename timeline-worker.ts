import { readLedger } from "./space-log.ts";

// Keep parsing the journal off the input/render thread as history grows.
self.onmessage=()=>self.postMessage(readLedger());
