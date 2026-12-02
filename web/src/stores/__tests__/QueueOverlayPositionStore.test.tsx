import { act, renderHook } from "@testing-library/react";
import useAuth from "../useAuth";
import {
  queueOverlayPositionKey,
  useQueueOverlayPosition,
  useQueueOverlayPositionStore
} from "../QueueOverlayPositionStore";

const position = { anchorX: "right", anchorY: "bottom", x: 12, y: 30 } as const;

beforeEach(() => {
  localStorage.clear();
  useQueueOverlayPositionStore.setState({ positions: {} });
  useAuth.setState({ user: { id: "u1" } });
});

describe("queueOverlayPositionKey", () => {
  it("separates anonymous and signed-in users", () => {
    expect(queueOverlayPositionKey(null)).toMatch(/:anonymous$/);
    expect(queueOverlayPositionKey("u1")).toMatch(/:user:u1$/);
    expect(queueOverlayPositionKey("u1")).not.toBe(queueOverlayPositionKey("u2"));
  });
});

describe("useQueueOverlayPosition", () => {
  it("is null with nothing stored", () => {
    const { result } = renderHook(() => useQueueOverlayPosition());
    expect(result.current.position).toBeNull();
  });

  it("reads a saved position from localStorage", () => {
    localStorage.setItem(
      queueOverlayPositionKey("u1"),
      JSON.stringify(position)
    );
    const { result } = renderHook(() => useQueueOverlayPosition());
    expect(result.current.position).toEqual(position);
  });

  it("ignores corrupt saved data", () => {
    localStorage.setItem(queueOverlayPositionKey("u1"), "{not json");
    const { result } = renderHook(() => useQueueOverlayPosition());
    expect(result.current.position).toBeNull();
  });

  it("persists a dropped position and shares it with other readers", () => {
    const a = renderHook(() => useQueueOverlayPosition());
    const b = renderHook(() => useQueueOverlayPosition());
    act(() => a.result.current.setPosition(position));
    expect(b.result.current.position).toEqual(position);
    expect(
      JSON.parse(localStorage.getItem(queueOverlayPositionKey("u1")) ?? "null")
    ).toEqual(position);
  });

  it("removes the saved entry when reset to the default", () => {
    const { result } = renderHook(() => useQueueOverlayPosition());
    act(() => result.current.setPosition(position));
    act(() => result.current.setPosition(null));
    expect(result.current.position).toBeNull();
    expect(localStorage.getItem(queueOverlayPositionKey("u1"))).toBeNull();
  });

  it("keeps positions per user", () => {
    const { result } = renderHook(() => useQueueOverlayPosition());
    act(() => result.current.setPosition(position));
    act(() => useAuth.setState({ user: { id: "u2" } }));
    expect(result.current.position).toBeNull();
  });
});
