import * as models from "@nodetool-ai/models";
import * as documents from "@nodetool-ai/document-services";
import * as sync from "@nodetool-ai/project-services/document-file-sync";
import * as timelineFile from "@nodetool-ai/project-services/timeline-file";
import * as schema from "@nodetool-ai/protocol/api-schemas/timeline.js";
globalThis.__nodetool = { models, documents, sync, timelineFile, schema };
