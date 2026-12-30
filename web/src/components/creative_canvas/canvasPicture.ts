/**
 * A picture of a saved canvas, for a card or a tile that lists it.
 *
 * The canvas code loads on first use: a page that lists files must not pull
 * the editor in.
 */

/** Longest edge of the picture, in px. */
const PICTURE_WIDTH = 640;

/** The whole board, centred on a picture of the given aspect. Null when empty. */
export const drawCanvasPicture = async (
  id: string,
  { dark, aspect }: { dark: boolean; aspect: number }
): Promise<string | null> => {
  const [
    { loadServerCanvas },
    { boardRegion, captureBoard, toJpeg },
    { useStoryboardStore },
    { responseToBoard },
    { trpcClient }
  ] = await Promise.all([
    import("./canvasPersistence"),
    import("./canvasCapture"),
    import("../../editor_host/storyboard/StoryboardStore"),
    import("@nodetool-ai/storyboard-editor/sync"),
    import("../../trpc/client")
  ]);
  const { doc } = await loadServerCanvas(id);
  const region = boardRegion(doc);
  if (!region) {
    return null;
  }

  // The capture reads a linked storyboard from the store.
  const boardIds = new Set<string>();
  for (const item of doc.items) {
    if (
      item.type === "storyboard-strip" ||
      item.type === "storyboard-shot" ||
      item.type === "take"
    ) {
      boardIds.add(item.storyboardId);
    } else if (item.type === "linked" && item.kind === "shot") {
      boardIds.add(item.refId);
    }
  }
  await Promise.all(
    [...boardIds].map(async (boardId) => {
      if (useStoryboardStore.getState().boards[boardId]) {
        return;
      }
      const response = await trpcClient.storyboards.get
        .query({ id: boardId })
        .catch(() => null);
      const store = useStoryboardStore.getState();
      if (response && !store.boards[boardId]) {
        const serverBoard = responseToBoard(response);
        store.loadBoard(boardId, serverBoard);
        store.setServerRevision(boardId, response.updatedAt, {
          ...serverBoard,
          id: boardId,
          updatedAt: 0
        });
      }
    })
  );

  const width = Math.max(region.width, region.height * aspect);
  const height = width / aspect;
  const picture = await captureBoard(
    {
      items: doc.items,
      relationships: doc.relationships,
      requests: doc.requests,
      tags: {},
      selectedIds: [],
      frame: { width: 0, height: 0, dark }
    },
    {
      region: {
        x: region.x - (width - region.width) / 2,
        y: region.y - (height - region.height) / 2,
        width,
        height
      },
      maxEdge: PICTURE_WIDTH,
      tags: false
    }
  );
  return toJpeg(picture);
};
