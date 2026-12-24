/**
 * @jest-environment jsdom
 */
jest.mock("../../stores/BASE_URL", () => ({ BASE_URL: "" }));
jest.mock("../supabaseClient", () => ({
  supabase: {
    auth: {
      getSession: jest.fn().mockResolvedValue({
        data: { session: { access_token: "account-token", user: { id: "me" } } }
      })
    }
  }
}));

const DOCUMENT = { type: "timeline", id: "t1", name: "Cut", role: "editor" };
const sessionAt = (expires_at: string) => ({
  token: "ntg_ana",
  expires_at,
  user: { id: "g1", name: "Ana" }
});
const LIVE = sessionAt("2999-01-01T00:00:00.000Z");
const STORAGE_KEY = "nodetool.guestSession";

/** Guest mode is read once per page load, so each test loads the modules anew. */
const loadAt = (path: string) => {
  window.history.replaceState(null, "", path);
  jest.resetModules();
  return {
    guest: require("../guestSession") as typeof import("../guestSession"),
    auth: require("../auth") as typeof import("../auth"),
    config: require("../runtimeConfig") as typeof import("../runtimeConfig")
  };
};

const answer = (status: number, body: unknown) => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok: status < 400,
    status,
    json: async () => body
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

describe("guestSession", () => {
  beforeEach(() => window.localStorage.clear());

  it("joins with a name and sends the guest's credential from then on", async () => {
    const { guest, auth, config } = loadAt("/guest/tok~sig");
    expect(config.isAuthRequired()).toBe(true);
    expect(await auth.authHeader()).toEqual({});
    const fetchMock = answer(200, { ...LIVE, document: DOCUMENT });
    await expect(guest.joinAsGuest("tok~sig", "Ana")).resolves.toEqual(DOCUMENT);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      link: "tok~sig",
      name: "Ana"
    });
    expect(await auth.authHeader()).toEqual({ Authorization: "Bearer ntg_ana" });
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual(LIVE);
  });

  it("presents the stored session when the guest comes back", async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(LIVE));
    const { guest } = loadAt("/guest/tok~sig");
    const fetchMock = answer(200, { ...LIVE, document: DOCUMENT });
    await guest.joinAsGuest("tok~sig");
    expect(fetchMock.mock.calls[0][1].headers.get("Authorization")).toBe(
      "Bearer ntg_ana"
    );
  });

  it("leaves the other tabs of the same browser alone", async () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(LIVE));
    const { guest, auth, config } = loadAt("/workspace");
    expect(guest.isGuestPage()).toBe(false);
    expect(config.isAuthRequired()).toBe(false);
    expect(await auth.authHeader()).toEqual({
      Authorization: "Bearer account-token"
    });
  });

  it("stays a guest page after in-app navigation", () => {
    const { guest, config } = loadAt("/guest/tok~sig");
    window.history.pushState(null, "", "/workspace");
    expect(guest.isGuestPage()).toBe(true);
    expect(config.isAuthRequired()).toBe(true);
  });

  it("ignores an expired or unreadable session", () => {
    for (const stored of [
      JSON.stringify(sessionAt("2001-01-01T00:00:00.000Z")),
      JSON.stringify({}),
      "{not json"
    ]) {
      window.localStorage.setItem(STORAGE_KEY, stored);
      expect(loadAt("/guest/tok~sig").guest.getGuestSession()).toBeNull();
    }
  });

  it("reports the server's reason, or a failed request", async () => {
    const { guest } = loadAt("/guest/tok~sig");
    answer(404, { error: "guest_link_unavailable" });
    await expect(guest.fetchGuestLink("tok~sig")).rejects.toMatchObject({
      code: "guest_link_unavailable"
    });
    answer(502, null);
    await expect(guest.fetchGuestLink("tok~sig")).rejects.toMatchObject({
      code: "request_failed"
    });
    global.fetch = jest.fn().mockRejectedValue(new TypeError("offline"));
    await expect(guest.joinAsGuest("tok~sig", "Ana")).rejects.toMatchObject({
      code: "request_failed"
    });
    expect(guest.getGuestSession()).toBeNull();
  });
});
