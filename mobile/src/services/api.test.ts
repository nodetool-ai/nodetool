/**
 * Tests for ApiService.request() and uploadAsset() — covers the ApiError type,
 * the request timeout, and the retry behaviour (5xx / network errors retried,
 * 4xx failing fast). `fetch` is mocked globally.
 */

import { apiService, ApiError } from './api';
import { useAuthStore } from '../stores/AuthStore';

// apiHost is consulted for the base URL; pin it so URLs are deterministic.
jest.mock('./apiHost', () => ({
  getApiHost: jest.fn().mockReturnValue('http://localhost:7777'),
  loadApiHost: jest.fn().mockResolvedValue('http://localhost:7777'),
  saveApiHost: jest.fn().mockResolvedValue(undefined),
  setCachedApiHost: jest.fn(),
}));

// No session → no Authorization header. uploadAsset dynamically imports this.
jest.mock('../stores/AuthStore', () => ({
  useAuthStore: {
    getState: jest.fn().mockReturnValue({ session: null }),
  },
}));

// The tRPC client is only exercised by getThreadMessages below.
const mockMessagesListQuery = jest.fn();
jest.mock('../trpc/client', () => ({
  createMobileTRPCClient: jest.fn(() => ({
    messages: {
      list: {
        query: (...args: unknown[]) => mockMessagesListQuery(...args),
      },
    },
  })),
}));

interface MockResponseInit {
  ok: boolean;
  status: number;
  json?: unknown;
  text?: string;
}

function mockResponse({ ok, status, json, text }: MockResponseInit): Response {
  const partial: Pick<Response, 'ok' | 'status' | 'json' | 'text'> = {
    ok,
    status,
    json: jest.fn().mockResolvedValue(json ?? {}),
    text: jest.fn().mockResolvedValue(text ?? ''),
  };
  // SAFETY: `ApiService` reads only ok/status/json/text off a response.
  return partial as Response;
}

const mockFetch = jest.fn();

describe('ApiService request (via listApplications)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch;
  });

  it('returns parsed JSON on success', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, json: [{ node_type: 'a' }] })
    );

    const result = await apiService.listApplications();

    expect(result).toEqual([{ node_type: 'a' }]);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledWith(
      'http://localhost:7777/api/applications',
      expect.objectContaining({ signal: expect.any(Object) })
    );
  });

  it('throws ApiError on a 4xx and does NOT retry', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: false, status: 404, text: 'not found' })
    );

    await expect(apiService.listApplications()).rejects.toBeInstanceOf(ApiError);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('exposes the status and body on the ApiError', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: false, status: 400, text: 'bad input' })
    );

    await expect(apiService.listApplications()).rejects.toMatchObject({
      status: 400,
      body: 'bad input',
    });
  });

  it('retries a 5xx and succeeds on a later attempt', async () => {
    mockFetch
      .mockResolvedValueOnce(mockResponse({ ok: false, status: 503, text: 'down' }))
      .mockResolvedValueOnce(mockResponse({ ok: true, status: 200, json: [{ ok: 1 }] }));

    const result = await apiService.listApplications();

    expect(result).toEqual([{ ok: 1 }]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('retries a network error and succeeds', async () => {
    mockFetch
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(mockResponse({ ok: true, status: 200, json: [] }));

    const result = await apiService.listApplications();

    expect(result).toEqual([]);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('gives up after exhausting retries on persistent 5xx', async () => {
    mockFetch.mockResolvedValue(
      mockResponse({ ok: false, status: 500, text: 'boom' })
    );

    await expect(apiService.listApplications()).rejects.toBeInstanceOf(ApiError);
    // initial attempt + MAX_RETRIES (2) = 3 calls
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });
});

describe('ApiService request auth failures', () => {
  const getState = useAuthStore.getState as jest.Mock;
  const refreshSession = jest.fn();
  const handleSessionExpired = jest.fn();
  let token = 'old';

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch;
    token = 'old';
    getState.mockImplementation(() => ({
      session: { access_token: token },
      refreshSession,
      handleSessionExpired,
    }));
  });

  afterEach(() => {
    getState.mockReturnValue({ session: null });
  });

  it('does not touch the session on a 403', async () => {
    mockFetch.mockResolvedValueOnce(mockResponse({ ok: false, status: 403, text: 'denied' }));

    await expect(apiService.listApplications()).rejects.toMatchObject({ status: 403 });
    expect(refreshSession).not.toHaveBeenCalled();
    expect(handleSessionExpired).not.toHaveBeenCalled();
  });

  it('refreshes the token once on a 401 and resends with the new token', async () => {
    refreshSession.mockImplementation(async () => {
      token = 'new';
      return true;
    });
    mockFetch
      .mockResolvedValueOnce(mockResponse({ ok: false, status: 401, text: 'expired' }))
      .mockResolvedValueOnce(mockResponse({ ok: true, status: 200, json: [] }));

    await expect(apiService.listApplications()).resolves.toEqual([]);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    const retried = mockFetch.mock.calls[1][1] as RequestInit;
    expect(new Headers(retried.headers).get('Authorization')).toBe('Bearer new');
  });

  it('gives up when the refresh fails', async () => {
    refreshSession.mockResolvedValue(false);
    mockFetch.mockResolvedValue(mockResponse({ ok: false, status: 401, text: 'expired' }));

    await expect(apiService.listApplications()).rejects.toMatchObject({ status: 401 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it('does not refresh twice when the resent request also gets a 401', async () => {
    refreshSession.mockResolvedValue(true);
    mockFetch.mockResolvedValue(mockResponse({ ok: false, status: 401, text: 'expired' }));

    await expect(apiService.listApplications()).rejects.toMatchObject({ status: 401 });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});

describe('ApiService.uploadAsset', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch;
  });

  it('does NOT set a Content-Type header (preserves the multipart boundary)', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, json: { id: 'asset-1' } })
    );

    await apiService.uploadAsset({
      uri: 'file:///tmp/x.png',
      name: 'x.png',
      contentType: 'image/png',
      parentId: 'root',
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0];
    const headers = init.headers as Record<string, string>;
    const headerKeys = Object.keys(headers).map((k) => k.toLowerCase());
    expect(headerKeys).not.toContain('content-type');
  });

  it('posts FormData to the assets endpoint', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: true, status: 200, json: { id: 'asset-2' } })
    );

    const result = await apiService.uploadAsset({
      uri: 'file:///tmp/y.png',
      name: 'y.png',
      contentType: 'image/png',
      parentId: 'root',
    });

    expect(result).toEqual({ id: 'asset-2' });
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe('http://localhost:7777/api/assets');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
  });

  it('throws ApiError when the upload fails', async () => {
    mockFetch.mockResolvedValueOnce(
      mockResponse({ ok: false, status: 413, text: 'too large' })
    );

    await expect(
      apiService.uploadAsset({
        uri: 'file:///tmp/big.png',
        name: 'big.png',
        contentType: 'image/png',
        parentId: 'root',
      })
    ).rejects.toMatchObject({ status: 413 });
  });
});

describe('ApiService.resolveUrl', () => {
  it('refuses an asset:// URN', () => {
    // The bytes live under `<user_id>/<asset_id>.<ext>` behind a signed URL,
    // so there is no correct rewrite here — `useResolvedMediaUri` looks the
    // asset up and reads its `get_url` instead.
    expect(
      apiService.resolveUrl('asset://5262eb0ff8f14873ac673ace9eff8ad8.png')
    ).toBeNull();
  });

  it('leaves absolute URLs untouched', () => {
    expect(apiService.resolveUrl('https://cdn.example.com/a.png')).toBe(
      'https://cdn.example.com/a.png'
    );
  });

  it('prefixes relative paths with the API host', () => {
    expect(apiService.resolveUrl('/api/assets/1')).toBe(
      'http://localhost:7777/api/assets/1'
    );
  });

  it('returns null for empty input', () => {
    expect(apiService.resolveUrl(undefined)).toBeNull();
  });
});

describe('ApiService.getThreadMessages', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('queries tRPC messages.list with reverse: true and returns chronological order', async () => {
    const newest = { id: 'm2', role: 'assistant', content: 'Hi', thread_id: 't1' };
    const oldest = { id: 'm1', role: 'user', content: 'Hello', thread_id: 't1' };
    mockMessagesListQuery.mockResolvedValueOnce({
      messages: [newest, oldest],
      next: null,
    });

    const result = await apiService.getThreadMessages('t1');

    expect(mockMessagesListQuery).toHaveBeenCalledWith({
      thread_id: 't1',
      limit: 100,
      reverse: true,
    });
    expect(result).toEqual([oldest, newest]);
  });
});
