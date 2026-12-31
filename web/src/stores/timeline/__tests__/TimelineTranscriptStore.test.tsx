import { act, renderHook } from "@testing-library/react";
import { type ReactNode } from "react";
import { createTimelineInstance, TimelineProvider } from "../../../editor_host/timeline/TimelineInstance";
import { TimelineTranscriptProvider, useTimelineTranscriptStore } from "../../../editor_host/timeline/TimelineTranscriptStore";

const mockRpc = jest.fn();
jest.mock("../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: (...args: unknown[]) => mockRpc(...args)
}));
jest.mock("../../AssetStore", () => ({
  useAssetStore: { getState: () => ({ get: async () => null }) }
}));

it("keeps transcript configuration and in-flight narration with the background editor", async () => {
  const first = createTimelineInstance();
  const second = createTimelineInstance();
  first.doc.setState({sequenceId:"first"});
  second.doc.setState({sequenceId:"second"});
  const pending = Promise.withResolvers<{ asset_ids: string[] }>();
  mockRpc.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({words: []});
  const mount = (instance: typeof first, active: boolean) => renderHook(
    () => useTimelineTranscriptStore((state) => state),
    { wrapper: ({children}: {children: ReactNode}) => (
      <TimelineProvider active={active} instance={instance}>
        <TimelineTranscriptProvider>{children}</TimelineTranscriptProvider>
      </TimelineProvider>
    ) }
  );
  const left = mount(first, false);
  const right = mount(second, true);
  let clipId = "";
  act(() => {
    left.result.current.setConfig({ttsVoice:"test-voice"});
    clipId = left.result.current.addBeat("A line.");
  });
  expect(right.result.current.config.ttsVoice).not.toBe("test-voice");
  expect(first.doc.getState().clips[0].id).toBe(clipId);
  second.doc.setState({clips:first.doc.getState().clips});
  await act(async () => {
    const narration = left.result.current.generateBeat(clipId);
    pending.resolve({asset_ids:["audio"]});
    await narration;
  });
  expect(first.doc.getState().clips[0].currentAssetId).toBe("audio");
  expect(second.doc.getState().clips[0].currentAssetId).toBeUndefined();
  expect(right.result.current.clipStatus).toEqual({});
  left.unmount();
  right.unmount();
});
