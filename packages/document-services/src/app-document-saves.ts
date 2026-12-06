/**
 * The save schemas of JS scripts and applications. The `documents` module
 * imports this file only when it checks or answers a save of these kinds,
 * so a guest that never saves one never builds the application schemas.
 * The schemas live in the protocol, which the C++ validators share.
 */

export {
  applicationResponse,
  applicationUpdateInput as updateApplicationInput,
  applicationUpdateOutput as updateApplicationOutput,
  type ApplicationUpdateInput as UpdateApplicationInput,
  type ApplicationUpdateOutput as UpdateApplicationOutput
} from "@nodetool-ai/protocol/api-schemas/applications.js";
export {
  jsScriptResponse,
  jsScriptUpdateInput,
  jsScriptUpdateOutput,
  type JsScriptUpdateInput,
  type JsScriptUpdateOutput
} from "@nodetool-ai/protocol/api-schemas/js-scripts.js";
