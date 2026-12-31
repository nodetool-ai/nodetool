import { createServerHost } from "@nodetool-ai/editor-host-server";

async function exerciseServerHost(): Promise<void> {
  const id = "0123456789abcdef0123456789abcdef";
  const host = createServerHost({
    baseUrl: "https://editor.invalid",
    getToken: () => "fixture-token",
    fetch: async (url, init) => {
      if (
        String(url) !==
          "https://editor.invalid/trpc/documents.live.getSnapshot?batch=1" ||
        new Headers(init?.headers).get("authorization") !==
          "Bearer fixture-token"
      ) {
        throw new Error("Missing authenticated snapshot request");
      }
      return Response.json([
        {
          result: {
            data: {
              id,
              kind: "jsscript",
              projectId: "default",
              revision: 1,
              schemaVersion: 1,
              document: { code: "return input" },
              updatedAt: "2026-01-01T00:00:00Z",
              history: {
                canUndo: false,
                canRedo: false,
                undoDepth: 0,
                redoDepth: 0,
                undoLabel: "",
                redoLabel: ""
              }
            }
          }
        }
      ]);
    }
  });
  try {
    const snapshot = await host.documents.getSnapshot<{ code: string }>({
      userId: "fixture",
      kind: "jsscript",
      id
    });
    if (snapshot.id !== id || snapshot.document.code !== "return input") {
      throw new Error("Failed to load the JS Script snapshot");
    }
  } finally {
    host.dispose();
  }
  document.body.dataset.ready = "true";
}

void exerciseServerHost();
