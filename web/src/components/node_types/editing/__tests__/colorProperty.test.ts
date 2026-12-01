import { renderHook, act } from "@testing-library/react";
import {
  readColorProperty,
  toColorProperty,
  useColorProperty
} from "../colorProperty";

describe("colorProperty", () => {
  it("reads the stored value or the fallback", () => {
    const props = { color: { type: "color", value: "#123456" } };
    expect(readColorProperty(props, "color", "#000000")).toBe("#123456");
    expect(readColorProperty(props, "other", "#ff0000")).toBe("#ff0000");
  });

  it("falls back when the picker clears the color", () => {
    expect(toColorProperty(null, "#00ff00")).toEqual({
      type: "color",
      value: "#00ff00"
    });
  });

  it("writes the property and completes the edit", () => {
    const setProperty = jest.fn();
    const setPropertyComplete = jest.fn();
    const { result } = renderHook(() =>
      useColorProperty({}, "key_color", "#00ff00", setProperty, setPropertyComplete)
    );
    expect(result.current.color).toBe("#00ff00");
    act(() => result.current.onColorChange("#abcdef"));
    expect(setProperty).toHaveBeenCalledWith("key_color", {
      type: "color",
      value: "#abcdef"
    });
    expect(setPropertyComplete).toHaveBeenCalledTimes(1);
  });
});
