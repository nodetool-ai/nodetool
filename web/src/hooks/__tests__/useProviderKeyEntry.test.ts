import { act, renderHook } from "@testing-library/react";

import { asMock } from "../../test-utils/doubles";
import useSecretsStore from "../../stores/SecretsStore";
import { useProviderKeyEntry } from "../useProviderKeyEntry";

jest.mock("../../stores/SecretsStore");

const updateSecret = jest.fn();
const validateSecret = jest.fn();
const onSaved = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  updateSecret.mockResolvedValue(undefined);
  asMock(useSecretsStore).mockImplementation(
    <T,>(selector: (s: { updateSecret: jest.Mock; validateSecret: jest.Mock }) => T) =>
      selector({ updateSecret, validateSecret })
  );
});

const typed = (value: string, hasSecretKey = true) => {
  const hook = renderHook(() =>
    useProviderKeyEntry(hasSecretKey ? "GROQ_API_KEY" : undefined, onSaved, "provider_setup")
  );
  act(() => hook.result.current.setValue(value));
  return hook;
};

describe("useProviderKeyEntry", () => {
  it("stores a key the provider accepts and reports it verified", async () => {
    const validation = { status: "valid" };
    validateSecret.mockResolvedValue(validation);
    const { result } = typed("  gsk-1  ");
    await act(() => result.current.save());
    expect(validateSecret).toHaveBeenCalledWith("GROQ_API_KEY", "gsk-1");
    expect(updateSecret).toHaveBeenCalledWith("GROQ_API_KEY", "gsk-1");
    expect(onSaved).toHaveBeenCalledWith({ status: "verified", validation });
    expect(result.current.value).toBe("");
  });

  it("stores a key nothing could check and reports it unchecked", async () => {
    const validation = { status: "unverifiable" };
    validateSecret.mockResolvedValue(validation);
    const { result } = typed("gsk-1");
    await act(() => result.current.save());
    expect(updateSecret).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledWith({ status: "unavailable", validation });
  });

  it("does not store a key the provider refuses", async () => {
    validateSecret.mockResolvedValue({ status: "invalid" });
    const { result } = typed("gsk-bad");
    await act(() => result.current.save());
    expect(updateSecret).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(result.current.rejected).toBe(true);
    expect(result.current.value).toBe("gsk-bad");
  });

  it("clears the rejection when the person types again", async () => {
    validateSecret.mockResolvedValue({ status: "invalid" });
    const { result } = typed("gsk-bad");
    await act(() => result.current.save());
    act(() => result.current.setValue("gsk-good"));
    expect(result.current.rejected).toBe(false);
  });

  it("stores a refused key without a second probe when the person insists", async () => {
    validateSecret.mockResolvedValue({ status: "invalid" });
    const { result } = typed("gsk-bad");
    await act(() => result.current.save());
    await act(() => result.current.saveAnyway());
    expect(validateSecret).toHaveBeenCalledTimes(1);
    expect(updateSecret).toHaveBeenCalledWith("GROQ_API_KEY", "gsk-bad");
    expect(onSaved).toHaveBeenCalledWith({ status: "rejected" });
    expect(result.current.rejected).toBe(false);
  });

  it("reports a failed save and keeps the typed key", async () => {
    validateSecret.mockResolvedValue({ status: "valid" });
    updateSecret.mockRejectedValue(new Error("offline"));
    const { result } = typed("gsk-1");
    await act(() => result.current.save());
    expect(result.current.saveFailed).toBe(true);
    expect(result.current.value).toBe("gsk-1");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it.each([
    ["an empty field", "   ", true],
    ["no secret to store under", "gsk-1", false]
  ])("does nothing with %s", async (_case, value, hasSecretKey) => {
    const { result } = typed(value, hasSecretKey);
    await act(() => result.current.save());
    expect(validateSecret).not.toHaveBeenCalled();
    expect(updateSecret).not.toHaveBeenCalled();
  });

  it("empties the field and its errors on reset", async () => {
    validateSecret.mockResolvedValue({ status: "invalid" });
    const { result } = typed("gsk-bad");
    await act(() => result.current.save());
    act(() => result.current.reset());
    expect(result.current.value).toBe("");
    expect(result.current.rejected).toBe(false);
  });
});
