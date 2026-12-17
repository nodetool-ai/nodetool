// Prints what the Node lock reader sees in a writer.lock record.
//   node read-lock-holder.mjs <lockPath>
import { readWriterLockHolder } from "@nodetool-ai/config/writer-lock";

console.log(JSON.stringify(readWriterLockHolder(process.argv[2]) ?? null));
