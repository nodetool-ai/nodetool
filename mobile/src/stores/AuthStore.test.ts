import { act } from '@testing-library/react-native';

type AuthChangeCallback = (
  event: string,
  session: Record<string, unknown> | null
) => void;

const mockUnsubscribe = jest.fn();
const mockGetSession = jest.fn();
const mockSignOut = jest.fn();
const mockOnAuthStateChange = jest.fn();
const mockSignInWithIdToken = jest.fn();
const mockRefreshSession = jest.fn();
const mockBindAuthRefresh = jest.fn();
const mockUnbindAuthRefresh = jest.fn();
const mockResetDocumentStores = jest.fn();
const mockGoogleConfigure = jest.fn();
const mockGoogleHasPlayServices = jest.fn();
const mockGoogleSignIn = jest.fn();
const mockWsServiceDisconnect = jest.fn();

jest.mock('../services/supabase', () => ({
  supabase: {
    auth: {
      getSession: (...args: unknown[]) => mockGetSession(...args),
      signOut: (...args: unknown[]) => mockSignOut(...args),
      onAuthStateChange: (...args: unknown[]) => mockOnAuthStateChange(...args),
      signInWithIdToken: (...args: unknown[]) => mockSignInWithIdToken(...args),
      refreshSession: (...args: unknown[]) => mockRefreshSession(...args),
    },
  },
  bindAuthRefreshToAppState: (...args: unknown[]) => mockBindAuthRefresh(...args),
  isSupabaseConfigured: true,
  SUPABASE_URL: 'https://test.supabase.co',
  SUPABASE_ANON_KEY: 'anon-test-key',
}));

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: {
    configure: (...args: unknown[]) => mockGoogleConfigure(...args),
    hasPlayServices: (...args: unknown[]) => mockGoogleHasPlayServices(...args),
    signIn: (...args: unknown[]) => mockGoogleSignIn(...args),
  },
}));

jest.mock('../documents/documentStore', () => ({
  resetDocumentStores: () => mockResetDocumentStores(),
}));

jest.mock('../services/WebSocketService', () => ({
  webSocketService: {
    disconnect: () => mockWsServiceDisconnect(),
  },
}));

import { useAuthStore } from './AuthStore';

describe('AuthStore', () => {
  let authChangeCallback: AuthChangeCallback | null = null;

  beforeEach(() => {
    jest.clearAllMocks();
    authChangeCallback = null;
    mockBindAuthRefresh.mockReturnValue(mockUnbindAuthRefresh);

    mockOnAuthStateChange.mockImplementation((callback: AuthChangeCallback) => {
      authChangeCallback = callback;
      return {
        data: {
          subscription: {
            unsubscribe: mockUnsubscribe,
          },
        },
      };
    });

    useAuthStore.setState({
      session: null,
      user: null,
      state: 'init',
      error: null,
      _authSubscription: null,
    });
  });

  it('initialize sets state to logged_out when no session exists', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });

    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    expect(useAuthStore.getState().state).toBe('logged_out');
    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('initialize sets state to logged_in when session exists', async () => {
    const session = { access_token: 'abc', user: { id: 'u1', email: 'x@y.z' } };
    mockGetSession.mockResolvedValue({ data: { session }, error: null });

    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    expect(useAuthStore.getState().state).toBe('logged_in');
    expect(useAuthStore.getState().session).toEqual(session);
    expect(useAuthStore.getState().user).toEqual(session.user);
  });

  it('initialize handles getSession error', async () => {
    mockGetSession.mockResolvedValue({
      data: { session: null },
      error: { message: 'network failure' },
    });

    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    expect(useAuthStore.getState().state).toBe('error');
    expect(useAuthStore.getState().error).toBe('network failure');
  });

  it('onAuthStateChange listener updates state on sign in', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });

    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    expect(authChangeCallback).not.toBeNull();

    const session = { access_token: 'tok', user: { id: 'u2', email: 'a@b.c' } };
    act(() => {
      authChangeCallback!('SIGNED_IN', session);
    });

    expect(useAuthStore.getState().state).toBe('logged_in');
    expect(useAuthStore.getState().user).toEqual(session.user);
  });

  it('signOut clears session and sets logged_out', async () => {
    useAuthStore.setState({
      session: { access_token: 't' } as never,
      user: { id: 'u' } as never,
      state: 'logged_in',
    });
    mockSignOut.mockResolvedValue({ error: null });

    await act(async () => {
      await useAuthStore.getState().signOut();
    });

    expect(useAuthStore.getState().state).toBe('logged_out');
    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('signOut still clears the local session when the network sign-out fails', async () => {
    useAuthStore.setState({
      session: { access_token: 't' } as never,
      user: { id: 'u' } as never,
      state: 'logged_in',
    });
    mockSignOut
      .mockResolvedValueOnce({ error: { message: 'Network request failed' } })
      .mockResolvedValueOnce({ error: null });

    await act(async () => {
      await useAuthStore.getState().signOut();
    });

    expect(mockSignOut).toHaveBeenLastCalledWith({ scope: 'local' });
    expect(useAuthStore.getState().state).toBe('logged_out');
    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().error).toBeNull();
  });

  it('signOut clears cached document stores and disconnects webSocketService', async () => {
    mockSignOut.mockResolvedValue({ error: null });

    await act(async () => {
      await useAuthStore.getState().signOut();
    });

    expect(mockResetDocumentStores).toHaveBeenCalled();
    expect(mockWsServiceDisconnect).toHaveBeenCalled();
  });

  it('receives TOKEN_REFRESHED after signOut and re-login with Google', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });
    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    mockSignOut.mockResolvedValue({ error: null });
    await act(async () => {
      await useAuthStore.getState().signOut();
    });

    const initialSession = { access_token: 'first', user: { id: 'g1' } };
    mockGoogleHasPlayServices.mockResolvedValue(true);
    mockGoogleSignIn.mockResolvedValue({ data: { idToken: 'google-tok' } });
    mockSignInWithIdToken.mockResolvedValue({
      data: { session: initialSession, user: initialSession.user },
      error: null,
    });

    await act(async () => {
      await useAuthStore.getState().signInWithGoogle();
    });

    expect(authChangeCallback).not.toBeNull();
    const refreshedSession = { access_token: 'refreshed', user: { id: 'g1' } };
    act(() => {
      authChangeCallback!('TOKEN_REFRESHED', refreshedSession);
    });

    expect(useAuthStore.getState().session).toEqual(refreshedSession);
    expect(useAuthStore.getState().state).toBe('logged_in');
  });

  it('initialize binds token auto-refresh to AppState once', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });

    await act(async () => {
      await useAuthStore.getState().initialize();
      await useAuthStore.getState().initialize();
    });

    expect(mockBindAuthRefresh).toHaveBeenCalledTimes(2);
    expect(mockUnbindAuthRefresh).toHaveBeenCalled();
  });

  describe('refreshSession', () => {
    it('stores the refreshed session and resolves true', async () => {
      useAuthStore.setState({ session: { access_token: 'old' } as never, state: 'logged_in' });
      const session = { access_token: 'new', user: { id: 'u' } };
      mockRefreshSession.mockResolvedValue({ data: { session }, error: null });

      const results = await Promise.all([
        useAuthStore.getState().refreshSession(),
        useAuthStore.getState().refreshSession(),
      ]);

      expect(results).toEqual([true, true]);
      expect(mockRefreshSession).toHaveBeenCalledTimes(1);
      expect(useAuthStore.getState().session).toBe(session);
      expect(useAuthStore.getState().state).toBe('logged_in');
    });

    it('expires the session when the refresh fails', async () => {
      useAuthStore.setState({ session: { access_token: 'old' } as never, state: 'logged_in' });
      mockRefreshSession.mockResolvedValue({
        data: { session: null },
        error: { message: 'invalid refresh token' },
      });

      await expect(useAuthStore.getState().refreshSession()).resolves.toBe(false);

      expect(useAuthStore.getState().session).toBeNull();
      expect(useAuthStore.getState().state).toBe('logged_out');
    });
  });

  it('handleSessionExpired clears the session and routes to logged_out', () => {
    useAuthStore.setState({
      session: { access_token: 't' } as never,
      user: { id: 'u' } as never,
      state: 'logged_in',
    });

    act(() => {
      useAuthStore.getState().handleSessionExpired();
    });

    expect(useAuthStore.getState().state).toBe('logged_out');
    expect(useAuthStore.getState().session).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(useAuthStore.getState().error).toMatch(/session expired/i);
  });

  it('handleSessionExpired is a no-op when already signed out', () => {
    useAuthStore.setState({ session: null, state: 'logged_out', error: null });

    act(() => {
      useAuthStore.getState().handleSessionExpired();
    });

    expect(useAuthStore.getState().error).toBeNull();
    expect(useAuthStore.getState().state).toBe('logged_out');
  });

  it('handleSessionExpired disconnects webSocketService and re-subscribes on re-login', async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'old', user: { id: 'u1' } } },
      error: null,
    });
    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    await act(async () => {
      useAuthStore.getState().handleSessionExpired();
    });

    expect(mockWsServiceDisconnect).toHaveBeenCalled();
    expect(mockUnbindAuthRefresh).toHaveBeenCalled();

    const newSession = { access_token: 'relogged', user: { id: 'u1' } };
    mockGoogleHasPlayServices.mockResolvedValue(true);
    mockGoogleSignIn.mockResolvedValue({ data: { idToken: 'google-tok' } });
    mockSignInWithIdToken.mockResolvedValue({
      data: { session: newSession, user: newSession.user },
      error: null,
    });

    await act(async () => {
      await useAuthStore.getState().signInWithGoogle();
    });

    const refreshedSession = { access_token: 'refreshed-2', user: { id: 'u1' } };
    act(() => {
      authChangeCallback!('TOKEN_REFRESHED', refreshedSession);
    });
    expect(useAuthStore.getState().session).toEqual(refreshedSession);
  });

  it('cleanup unsubscribes from auth changes and unbinds AppState refresh listener', async () => {
    mockGetSession.mockResolvedValue({ data: { session: null }, error: null });

    await act(async () => {
      await useAuthStore.getState().initialize();
    });

    expect(useAuthStore.getState()._authSubscription).not.toBeNull();
    mockUnbindAuthRefresh.mockClear();

    act(() => {
      useAuthStore.getState().cleanup();
      useAuthStore.getState().cleanup();
    });

    expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
    expect(mockUnbindAuthRefresh).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState()._authSubscription).toBeNull();
  });

  it('clearError resets the error to null', () => {
    useAuthStore.setState({ error: 'boom', state: 'error' });
    act(() => {
      useAuthStore.getState().clearError();
    });
    expect(useAuthStore.getState().error).toBeNull();
  });

  describe('signInWithGoogle', () => {
    it('exchanges Google ID token for a Supabase session on success', async () => {
      mockGoogleHasPlayServices.mockResolvedValue(true);
      mockGoogleSignIn.mockResolvedValue({
        data: { idToken: 'google-id-token-123' },
      });
      const session = { access_token: 'acc', user: { id: 'g1', email: 'g@u.com' } };
      mockSignInWithIdToken.mockResolvedValue({
        data: { session, user: session.user },
        error: null,
      });

      await act(async () => {
        await useAuthStore.getState().signInWithGoogle();
      });

      expect(mockGoogleHasPlayServices).toHaveBeenCalled();
      expect(mockGoogleSignIn).toHaveBeenCalled();
      expect(mockSignInWithIdToken).toHaveBeenCalledWith({
        provider: 'google',
        token: 'google-id-token-123',
        nonce: '',
      });
      expect(useAuthStore.getState().state).toBe('logged_in');
      expect(useAuthStore.getState().user).toEqual(session.user);
    });

    it('sets error when Google Sign-In returns no ID token', async () => {
      mockGoogleHasPlayServices.mockResolvedValue(true);
      mockGoogleSignIn.mockResolvedValue({ data: { idToken: null } });

      await act(async () => {
        await useAuthStore.getState().signInWithGoogle();
      });

      expect(useAuthStore.getState().state).toBe('error');
      expect(useAuthStore.getState().error).toMatch(/no id token/i);
    });

    it('sets error when Supabase rejects the ID token', async () => {
      mockGoogleHasPlayServices.mockResolvedValue(true);
      mockGoogleSignIn.mockResolvedValue({
        data: { idToken: 'bad-token' },
      });
      mockSignInWithIdToken.mockResolvedValue({
        data: { session: null, user: null },
        error: { message: 'Invalid token' },
      });

      await act(async () => {
        await useAuthStore.getState().signInWithGoogle();
      });

      expect(useAuthStore.getState().state).toBe('error');
      expect(useAuthStore.getState().error).toBe('Invalid token');
    });

    it('sets error when Google Sign-In throws', async () => {
      mockGoogleHasPlayServices.mockRejectedValue(new Error('No play services'));

      await act(async () => {
        await useAuthStore.getState().signInWithGoogle();
      });

      expect(useAuthStore.getState().state).toBe('error');
      expect(useAuthStore.getState().error).toBe('No play services');
    });
  });
});
