// The agent package, which the file sync loads only to import a file that
// another app edited. The write instance does not import such files: the
// server, or the next folder comparison, reads them back.
const leftOut = () => {
  throw new Error("the documents write instance does not import edited project files");
};
export const prepareTimelineDocumentForSave = leftOut;
export const prepareWorkflowGraphForSave = leftOut;
export const renderSketch = leftOut;
export const validateJsScriptDoc = leftOut;
