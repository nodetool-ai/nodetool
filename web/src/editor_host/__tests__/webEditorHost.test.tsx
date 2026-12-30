import { renderHook } from "@testing-library/react";
import { assertEditorHostContract } from "@nodetool-ai/editor-kit/testing";
import { useNotificationStore } from "../../stores/NotificationStore";
import { publishResourceChange, webDocumentFeed } from "../documentFeed";
import { getWebEditorHost, useWebEditorHost, WebEditorHostProvider } from "../webEditorHost";

jest.mock("../../stores/liveWebSocketConnection", () => ({
  ensureLiveWebSocketConnection: jest.fn()
}));

it("routes web resource updates and notifications through the shared port contract", async () => {
  useNotificationStore.setState({ notifications: [] });
  await assertEditorHostContract({
    host: getWebEditorHost(),
    publish: ({ kind, id, revision, baseRevision }) => {
      publishResourceChange({
        type: "resource_change", resource_type: kind, event: "updated",
        resource: { id }, revision, base_revision: baseRevision
      });
    },
    notifications: () => useNotificationStore.getState().notifications.map((item) => item.content)
  });
  expect(webDocumentFeed.has("script", "host-probe")).toBe(false);
});

it("keeps the mounted project ID when another tab opens on the same connection", () => {
  const first = renderHook(useWebEditorHost, {
    wrapper: ({ children }) => <WebEditorHostProvider projectId="p1">{children}</WebEditorHostProvider>
  });
  const second = renderHook(useWebEditorHost, {
    wrapper: ({ children }) => <WebEditorHostProvider projectId="p2">{children}</WebEditorHostProvider>
  });
  expect(second.result.current.projectId).toBe("p2");
  expect(first.result.current.projectId).toBe("p1");
  expect(first.result.current.documents).toBe(second.result.current.documents);
});
