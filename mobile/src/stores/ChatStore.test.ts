/**
 * Tests for ChatStore
 */

import { useChatStore, STREAM_LOST_ERROR } from './ChatStore';
import { useAuthStore } from './AuthStore';
import { WebSocketManager } from '../services/WebSocketManager';
import { apiService } from '../services/api';
import type { WebSocketMessageData } from '../types/chat';

// Mock WebSocketManager
jest.mock('../services/WebSocketManager', () => ({
  WebSocketManager: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn(),
    destroy: jest.fn(),
    send: jest.fn(),
    isConnected: jest.fn().mockReturnValue(true),
    setCallbacks: jest.fn(),
    getState: jest.fn().mockReturnValue('connected'),
  })),
}));

// `apiService` is a real singleton; only the URL lookup is stubbed on it.
const mockGetWebSocketUrl = jest
  .spyOn(apiService, 'getWebSocketUrl')
  .mockReturnValue('ws://localhost:7777/ws');

afterAll(() => {
  mockGetWebSocketUrl.mockRestore();
});

/** Jest mocks that keep each method's real signature. */
type MockedMethods<T, K extends keyof T> = {
  [P in K]: T[P] extends (...args: infer A) => infer R ? jest.Mock<R, A> : T[P];
};

type MockWsManager = MockedMethods<
  WebSocketManager,
  | 'connect'
  | 'disconnect'
  | 'destroy'
  | 'send'
  | 'isConnected'
  | 'setCallbacks'
  | 'getState'
>;

/** Every callback the store registers, so tests can fire them unguarded. */
type WebSocketCallbacks = Required<
  Parameters<WebSocketManager['setCallbacks']>[0]
>;

describe('ChatStore', () => {
  let mockWsManager: MockWsManager;

  beforeEach(() => {
    jest.clearAllMocks();
    
    // Reset the store
    useChatStore.setState({
      status: 'disconnected',
      statusMessage: null,
      error: null,
      wsManager: null,
      threads: {},
      currentThreadId: null,
      messageCache: {},
      isLoadingMessages: false,
    });

    // Setup mock WebSocket manager
    mockWsManager = {
      connect: jest.fn().mockResolvedValue(undefined),
      disconnect: jest.fn(),
      destroy: jest.fn(),
      send: jest.fn(),
      isConnected: jest.fn().mockReturnValue(true),
      setCallbacks: jest.fn(),
      getState: jest.fn().mockReturnValue('connected'),
    };
    
    (WebSocketManager as jest.Mock).mockImplementation(() => mockWsManager);
  });

  describe('Initial state', () => {
    it('has correct initial values', () => {
      const state = useChatStore.getState();
      
      expect(state.status).toBe('disconnected');
      expect(state.statusMessage).toBeNull();
      expect(state.error).toBeNull();
      expect(state.wsManager).toBeNull();
      expect(state.threads).toEqual({});
      expect(state.currentThreadId).toBeNull();
      expect(state.messageCache).toEqual({});
      expect(state.isLoadingMessages).toBe(false);
    });
  });

  describe('connect', () => {
    it('creates WebSocketManager with correct URL', async () => {
      await useChatStore.getState().connect();
      
      expect(apiService.getWebSocketUrl).toHaveBeenCalledWith('/ws');
      expect(WebSocketManager).toHaveBeenCalledWith(expect.objectContaining({
        url: 'ws://localhost:7777/ws',
        reconnect: true,
      }));
    });

    it('sets up callbacks on WebSocketManager', async () => {
      await useChatStore.getState().connect();
      
      expect(mockWsManager.setCallbacks).toHaveBeenCalledWith(expect.objectContaining({
        onStateChange: expect.any(Function),
        onMessage: expect.any(Function),
        onError: expect.any(Function),
        onReconnecting: expect.any(Function),
      }));
    });

    it('stores WebSocketManager instance', async () => {
      await useChatStore.getState().connect();
      
      expect(useChatStore.getState().wsManager).toBe(mockWsManager);
    });

    it('clears error on connect', async () => {
      useChatStore.setState({ error: 'Previous error' });
      
      await useChatStore.getState().connect();
      
      expect(useChatStore.getState().error).toBeNull();
    });

    it('destroys existing connection before creating new one', async () => {
      const destroy = jest.fn();
      const oldManager: Pick<WebSocketManager, 'destroy' | 'getState'> = {
        destroy,
        getState: () => 'failed',
      };
      // SAFETY: `connect()` only reads the previous manager's state and destroys it.
      useChatStore.setState({ wsManager: oldManager as WebSocketManager });
      
      await useChatStore.getState().connect();
      
      expect(destroy).toHaveBeenCalled();
    });

    it('keeps a live socket to the same server instead of recreating it', async () => {
      await useChatStore.getState().connect();
      useChatStore.setState({ status: 'streaming' });

      await useChatStore.getState().connect();

      expect(WebSocketManager).toHaveBeenCalledTimes(1);
      expect(mockWsManager.destroy).not.toHaveBeenCalled();
      expect(useChatStore.getState().status).toBe('streaming');
    });

    it('keeps a socket that is still connecting', async () => {
      await useChatStore.getState().connect();
      mockWsManager.getState.mockReturnValue('reconnecting');

      await useChatStore.getState().connect();

      expect(WebSocketManager).toHaveBeenCalledTimes(1);
    });

    it('replaces a socket that gave up', async () => {
      await useChatStore.getState().connect();
      mockWsManager.getState.mockReturnValue('failed');

      await useChatStore.getState().connect();

      expect(mockWsManager.destroy).toHaveBeenCalledTimes(1);
      expect(WebSocketManager).toHaveBeenCalledTimes(2);
    });

    it('throws error on connection failure', async () => {
      mockWsManager.connect.mockRejectedValue(new Error('Connection failed'));
      
      await expect(useChatStore.getState().connect()).rejects.toThrow('Connection failed');
    });

    it('passes a dynamic getHeaders provider that reads refreshed auth tokens', async () => {
      useAuthStore.setState({
        session: { access_token: 'token-1' } as never,
      });

      await useChatStore.getState().connect();

      const config = (WebSocketManager as jest.Mock).mock.calls[0][0] as {
        headers?: Record<string, string>;
        getHeaders?: () => Record<string, string>;
      };
      expect(config.headers).toBeUndefined();
      expect(config.getHeaders?.()).toEqual({ Authorization: 'Bearer token-1' });

      useAuthStore.setState({
        session: { access_token: 'token-2' } as never,
      });
      expect(config.getHeaders?.()).toEqual({ Authorization: 'Bearer token-2' });

      useAuthStore.setState({ session: null });
      expect(config.getHeaders?.()).toEqual({});
    });
  });

  describe('disconnect', () => {
    it('calls disconnect and destroy on WebSocketManager', async () => {
      await useChatStore.getState().connect();
      
      useChatStore.getState().disconnect();
      
      expect(mockWsManager.disconnect).toHaveBeenCalled();
      expect(mockWsManager.destroy).toHaveBeenCalled();
    });

    it('resets state on disconnect', async () => {
      await useChatStore.getState().connect();
      useChatStore.setState({ error: 'Some error', statusMessage: 'Some status' });
      
      useChatStore.getState().disconnect();
      
      const state = useChatStore.getState();
      expect(state.wsManager).toBeNull();
      expect(state.status).toBe('disconnected');
      expect(state.error).toBeNull();
      expect(state.statusMessage).toBeNull();
    });

    it('handles disconnect when not connected', () => {
      // Should not throw
      useChatStore.getState().disconnect();
      
      expect(useChatStore.getState().status).toBe('disconnected');
    });
  });

  describe('sendMessage', () => {
    beforeEach(async () => {
      await useChatStore.getState().connect();
      await useChatStore.getState().createNewThread();
    });

    it('sends message via WebSocket', async () => {
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      
      expect(mockWsManager.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'message',
        role: 'user',
        content: [{ type: 'text', text: 'Hello' }],
      }));
    });

    it('adds message to cache optimistically', async () => {
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      
      const messages = (useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || []);
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('user');
    });

    it('sets status to loading', async () => {
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      
      expect(useChatStore.getState().status).toBe('loading');
    });

    it('creates new thread if none exists', async () => {
      useChatStore.setState({ currentThreadId: null });
      
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      
      expect(useChatStore.getState().currentThreadId).toBeTruthy();
    });

    it('sets error if not connected', async () => {
      mockWsManager.isConnected.mockReturnValue(false);
      
      const sent = await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      
      expect(sent).toBe(false);
      expect(useChatStore.getState().error).toBe('Not connected to chat service');
    });

    it('resolves true once the message is sent', async () => {
      const sent = await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );

      expect(sent).toBe(true);
    });

    it('updates thread title on first message', async () => {
      const threadId = useChatStore.getState().currentThreadId!;
      
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello World Test' }],
        'Hello World Test'
      );
      
      const thread = useChatStore.getState().threads[threadId];
      expect(thread.title).toBe('Hello World Test');
    });

    it('truncates long titles', async () => {
      const longText = 'A'.repeat(100);
      const threadId = useChatStore.getState().currentThreadId!;
      // Thread title max length: 50 characters + 3 for ellipsis ('...')
      const MAX_TITLE_LENGTH = 50;
      const ELLIPSIS_LENGTH = 3;
      
      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: longText }],
        longText
      );
      
      const thread = useChatStore.getState().threads[threadId];
      expect(thread.title?.length ?? 0).toBeLessThanOrEqual(MAX_TITLE_LENGTH + ELLIPSIS_LENGTH);
    });

    it('handles send error', async () => {
      mockWsManager.send.mockImplementation(() => {
        throw new Error('Send failed');
      });
      
      const sent = await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );

      expect(sent).toBe(false);
      const state = useChatStore.getState();
      expect(state.error).toBe('Send failed');
      expect(state.status).toBe('connected');
      // The composer keeps the draft, so no orphan bubble for the failed send.
      expect(state.messageCache[state.currentThreadId!]).toHaveLength(0);
    });
  });

  describe('stopGeneration', () => {
    beforeEach(async () => {
      await useChatStore.getState().connect();
      await useChatStore.getState().createNewThread();
    });

    it('sends stop signal', () => {
      useChatStore.getState().stopGeneration();
      
      expect(mockWsManager.send).toHaveBeenCalledWith({
        type: 'stop',
        thread_id: useChatStore.getState().currentThreadId,
      });
    });

    it('resets status to connected', () => {
      useChatStore.setState({ status: 'loading' });
      
      useChatStore.getState().stopGeneration();
      
      expect(useChatStore.getState().status).toBe('connected');
    });

    it('does nothing if not connected', () => {
      mockWsManager.isConnected.mockReturnValue(false);
      mockWsManager.send.mockClear();
      
      useChatStore.getState().stopGeneration();
      
      expect(mockWsManager.send).not.toHaveBeenCalled();
    });

    it('does nothing if no current thread', () => {
      useChatStore.setState({ currentThreadId: null });
      mockWsManager.send.mockClear();
      
      useChatStore.getState().stopGeneration();
      
      expect(mockWsManager.send).not.toHaveBeenCalled();
    });

    it('handles send error', () => {
      mockWsManager.send.mockImplementation(() => {
        throw new Error('Send failed');
      });
      
      useChatStore.getState().stopGeneration();
      
      expect(useChatStore.getState().error).toBe('Failed to stop generation');
      expect(useChatStore.getState().status).toBe('error');
    });
  });

  describe('createNewThread', () => {
    it('creates thread with generated id', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      expect(threadId).toBe('test-uuid-1234');
    });

    it('adds thread to threads map', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      expect(useChatStore.getState().threads[threadId]).toBeTruthy();
    });

    it('sets current thread id', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      expect(useChatStore.getState().currentThreadId).toBe(threadId);
    });

    it('initializes message cache for thread', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      expect(useChatStore.getState().messageCache[threadId]).toEqual([]);
    });

    it('uses custom title if provided', async () => {
      const threadId = await useChatStore.getState().createNewThread('Custom Title');
      
      expect(useChatStore.getState().threads[threadId].title).toBe('Custom Title');
    });

    it('uses default title if not provided', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      expect(useChatStore.getState().threads[threadId].title).toBe('New conversation');
    });
  });

  describe('addMessageToCache', () => {
    it('adds message to specified thread', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      useChatStore.getState().addMessageToCache(threadId, {
        id: 'msg-1',
        type: 'message',
        role: 'user',
        content: 'Test',
      });
      
      expect(useChatStore.getState().messageCache[threadId]).toHaveLength(1);
    });

    it('creates message array if thread not in cache', () => {
      useChatStore.getState().addMessageToCache('new-thread', {
        id: 'msg-1',
        type: 'message',
        role: 'user',
        content: 'Test',
      });
      
      expect(useChatStore.getState().messageCache['new-thread']).toHaveLength(1);
    });

    it('appends to existing messages', async () => {
      const threadId = await useChatStore.getState().createNewThread();
      
      useChatStore.getState().addMessageToCache(threadId, {
        id: 'msg-1',
        type: 'message',
        role: 'user',
        content: 'First',
      });
      
      useChatStore.getState().addMessageToCache(threadId, {
        id: 'msg-2',
        type: 'message',
        role: 'assistant',
        content: 'Second',
      });
      
      expect(useChatStore.getState().messageCache[threadId]).toHaveLength(2);
    });
  });

  describe('WebSocket callbacks', () => {
    let callbacks: WebSocketCallbacks;

    beforeEach(async () => {
      await useChatStore.getState().connect();
      // `connect()` registers every callback in the set, so the tests below
      // can fire them without a null check on each one.
      callbacks = mockWsManager.setCallbacks.mock
        .calls[0][0] as WebSocketCallbacks;
      await useChatStore.getState().createNewThread();
    });

    describe('onStateChange', () => {
      it('updates status on state change', () => {
        callbacks.onStateChange('connecting', 'disconnected');

        expect(useChatStore.getState().status).toBe('connecting');
      });

      it('does not override loading/streaming status when connected', () => {
        useChatStore.setState({ status: 'loading' });
        
        callbacks.onStateChange('connected', 'connecting');

        expect(useChatStore.getState().status).toBe('loading');
      });

      it('reports a reply cut off by a dropped socket', () => {
        useChatStore.setState({ status: 'streaming' });

        callbacks.onStateChange('disconnected', 'connected');

        expect(useChatStore.getState().status).toBe('disconnected');
        expect(useChatStore.getState().error).toBe(STREAM_LOST_ERROR);
      });

      it('keeps the cut-off notice after the socket reconnects', () => {
        useChatStore.setState({ status: 'streaming' });
        callbacks.onStateChange('disconnected', 'connected');

        callbacks.onStateChange('connected', 'reconnecting');

        expect(useChatStore.getState().status).toBe('connected');
        expect(useChatStore.getState().error).toBe(STREAM_LOST_ERROR);
      });

      it('keeps a socket error through later transitions', () => {
        callbacks.onError(new Error('Connection closed (code 1011)'));

        callbacks.onStateChange('failed', 'disconnected');

        expect(useChatStore.getState().status).toBe('failed');
        expect(useChatStore.getState().error).toBe('Connection closed (code 1011)');
      });

      it('clears socket errors once connected again', () => {
        callbacks.onError(new Error('WebSocket error occurred'));

        callbacks.onStateChange('connected', 'reconnecting');

        expect(useChatStore.getState().error).toBeNull();
      });
    });

    describe('onError', () => {
      it('sets error message', () => {
        callbacks.onError(new Error('Connection error'));
        
        expect(useChatStore.getState().error).toBe('Connection error');
      });
    });

    describe('onReconnecting', () => {
      it('sets status message', () => {
        callbacks.onReconnecting(2, 5);
        
        expect(useChatStore.getState().statusMessage).toBe('Reconnecting... (2/5)');
      });
    });

    describe('onMessage', () => {
      it('handles message type', () => {
        const threadId = useChatStore.getState().currentThreadId;
        
        callbacks.onMessage({
          type: 'message',
          role: 'assistant',
          content: 'Hello',
          thread_id: threadId,
        });
        
        expect((useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || [])).toHaveLength(1);
      });

      it('handles chunk type - creates new message', () => {
        callbacks.onMessage({
          type: 'chunk',
          content: 'Hello',
          done: false,
        });
        
        expect(useChatStore.getState().status).toBe('streaming');
        expect((useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || [])).toHaveLength(1);
      });

      it('handles chunk type - appends to existing assistant message', () => {
        // First add an assistant message
        const threadId = useChatStore.getState().currentThreadId!;
        useChatStore.setState({
          messageCache: {
            [threadId]: [{
              id: 'local-stream-1',
              type: 'message',
              role: 'assistant',
              content: 'Hello',
            }],
          },
        });
        
        callbacks.onMessage({
          type: 'chunk',
          content: ' World',
          done: false,
        });
        
        const messages = (useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || []);
        expect(messages[0].content).toBe('Hello World');
      });

      it('routes a chunk to the thread it names, not the one on screen', () => {
        const streamingThread = 'thread-streaming';
        const newThread = 'thread-on-screen';
        useChatStore.setState({
          currentThreadId: newThread,
          messageCache: { [streamingThread]: [], [newThread]: [] },
        });

        callbacks.onMessage({
          type: 'chunk',
          content: 'Hello',
          done: false,
          thread_id: streamingThread,
        });

        const cache = useChatStore.getState().messageCache;
        expect(cache[streamingThread]).toHaveLength(1);
        expect(cache[streamingThread][0].content).toBe('Hello');
        expect(cache[newThread]).toHaveLength(0);
      });

      it('handles chunk done', () => {
        callbacks.onMessage({
          type: 'chunk',
          content: 'Hello',
          done: true,
        });
        
        expect(useChatStore.getState().status).toBe('connected');
      });

      it('handles job_update completed', () => {
        useChatStore.setState({ status: 'loading' });
        
        callbacks.onMessage({
          type: 'job_update',
          status: 'completed',
        });
        
        expect(useChatStore.getState().status).toBe('connected');
      });

      it('handles job_update failed', () => {
        callbacks.onMessage({
          type: 'job_update',
          status: 'failed',
          error: 'Job error',
        });
        
        expect(useChatStore.getState().status).toBe('error');
        expect(useChatStore.getState().error).toBe('Job error');
      });

      it('handles job_update failed without error message', () => {
        callbacks.onMessage({
          type: 'job_update',
          status: 'failed',
        });
        
        expect(useChatStore.getState().error).toBe('Job failed');
      });

      it('handles node_update running', () => {
        callbacks.onMessage({
          type: 'node_update',
          status: 'running',
          node_id: 'node-1',
          node_name: 'TestNode',
          node_type: 'nodetool.text.Concat',
        });

        expect(useChatStore.getState().statusMessage).toBe('TestNode');
      });

      it('handles node_update completed', () => {
        callbacks.onMessage({
          type: 'node_update',
          status: 'completed',
          node_id: 'node-1',
          node_name: 'TestNode',
          node_type: 'nodetool.text.Concat',
        });

        expect(useChatStore.getState().status).toBe('connected');
      });

      it('handles generation_stopped', () => {
        useChatStore.setState({ status: 'loading' });

        callbacks.onMessage({
          type: 'generation_stopped',
          message: 'Generation stopped by user',
        });

        expect(useChatStore.getState().status).toBe('connected');
      });

      it('handles error type', () => {
        callbacks.onMessage({
          type: 'error',
          message: 'Server error',
        });
        
        expect(useChatStore.getState().status).toBe('error');
        expect(useChatStore.getState().error).toBe('Server error');
      });

      it('handles error type without message', () => {
        callbacks.onMessage({
          type: 'error',
        });
        
        expect(useChatStore.getState().error).toBe('An error occurred');
      });

      it('ignores unknown message types', () => {
        const initialStatus = useChatStore.getState().status;

        // Deliberately outside the union: a newer server may send a type this
        // client has never heard of, and the store must not react to it. Built
        // the way it really lands — decoded from the wire.
        const unknownMessage: WebSocketMessageData = JSON.parse(
          '{"type":"unknown_type"}'
        );
        callbacks.onMessage(unknownMessage);

        expect(useChatStore.getState().status).toBe(initialStatus);
      });

      it('ignores non-essential messages while stopping', () => {
        useChatStore.setState({ status: 'stopping' });
        
        callbacks.onMessage({
          type: 'chunk',
          content: 'Should be ignored',
          done: false,
        });
        
        // No new message should be added
        expect((useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || [])).toHaveLength(0);
      });

      it('processes generation_stopped while stopping', () => {
        useChatStore.setState({ status: 'stopping' });

        callbacks.onMessage({
          type: 'generation_stopped',
          message: 'Generation stopped by user',
        });

        expect(useChatStore.getState().status).toBe('connected');
      });

      it('handles message without thread_id using current thread', () => {
        const threadId = useChatStore.getState().currentThreadId;
        
        callbacks.onMessage({
          type: 'message',
          role: 'assistant',
          content: 'Hello',
          // No thread_id
        });
        
        expect(useChatStore.getState().messageCache[threadId!]).toHaveLength(1);
      });

      it('replaces streaming placeholder with final message', () => {
        const threadId = useChatStore.getState().currentThreadId!;
        
        // Add streaming placeholder
        useChatStore.setState({
          messageCache: {
            [threadId]: [{
              id: 'local-stream-1',
              type: 'message',
              role: 'assistant',
              content: 'Streaming...',
            }],
          },
        });
        
        // Send final message
        callbacks.onMessage({
          type: 'message',
          id: 'server-123',
          role: 'assistant',
          content: 'Final content',
          thread_id: threadId,
        });
        
        const messages = (useChatStore.getState().messageCache[useChatStore.getState().currentThreadId!] || []);
        expect(messages).toHaveLength(1);
        expect(messages[0].content).toBe('Final content');
      });
    });
  });

  describe('setSelectedModel', () => {
    it('sets the selected language model', () => {
      const model = {
        type: 'language_model' as const,
        id: 'gpt-4',
        name: 'GPT-4',
        provider: 'openai' as const,
      };

      useChatStore.getState().setSelectedModel(model);
      
      expect(useChatStore.getState().selectedModel).toEqual(model);
    });

    it('replaces previously selected model', () => {
      const model1 = {
        type: 'language_model' as const,
        id: 'gpt-3.5-turbo',
        name: 'GPT-3.5 Turbo',
        provider: 'openai' as const,
      };
      
      const model2 = {
        type: 'language_model' as const,
        id: 'gpt-4',
        name: 'GPT-4',
        provider: 'openai' as const,
      };

      useChatStore.getState().setSelectedModel(model1);
      expect(useChatStore.getState().selectedModel).toEqual(model1);
      
      useChatStore.getState().setSelectedModel(model2);
      expect(useChatStore.getState().selectedModel).toEqual(model2);
    });
  });

  describe('sendMessage safety timeout', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('surfaces a timeout error if the server never responds', async () => {
      await useChatStore.getState().connect();
      await useChatStore.getState().createNewThread();

      await useChatStore.getState().sendMessage(
        [{ type: 'text', text: 'Hello' }],
        'Hello'
      );
      expect(useChatStore.getState().status).toBe('loading');

      jest.advanceTimersByTime(5 * 60 * 1000);

      const state = useChatStore.getState();
      expect(state.status).toBe('error');
      expect(state.error).toMatch(/timed out/i);
    });
  });

  describe('loadThreadFromServer', () => {
    afterEach(() => {
      jest.restoreAllMocks();
      (WebSocketManager as jest.Mock).mockImplementation(() => mockWsManager);
    });

    it('fetches thread metadata and messages and populates messageCache', async () => {
      const getThreadSpy = jest.spyOn(apiService, 'getThread').mockResolvedValue({
        id: 'thread-hist-1',
        user_id: 'u1',
        title: 'Past chat',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:05:00Z',
      });
      const historyMessages = [
        { id: 'm1', type: 'message' as const, role: 'user', content: 'Hi', thread_id: 'thread-hist-1' },
        { id: 'm2', type: 'message' as const, role: 'assistant', content: 'Hello!', thread_id: 'thread-hist-1' },
      ];
      const getMessagesSpy = jest
        .spyOn(apiService, 'getThreadMessages')
        .mockResolvedValue(historyMessages);

      await useChatStore.getState().loadThreadFromServer('thread-hist-1');

      expect(getThreadSpy).toHaveBeenCalledWith('thread-hist-1');
      expect(getMessagesSpy).toHaveBeenCalledWith('thread-hist-1');
      const state = useChatStore.getState();
      expect(state.currentThreadId).toBe('thread-hist-1');
      expect(state.threads['thread-hist-1']?.title).toBe('Past chat');
      expect(state.messageCache['thread-hist-1']).toEqual(historyMessages);
      expect(state.isLoadingMessages).toBe(false);
    });

    it('keeps thread metadata when fetching messages fails', async () => {
      jest.spyOn(apiService, 'getThread').mockResolvedValue({
        id: 'thread-hist-2',
        user_id: 'u1',
        title: 'Partial load',
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:05:00Z',
      });
      jest.spyOn(apiService, 'getThreadMessages').mockRejectedValue(new Error('Network error'));

      await useChatStore.getState().loadThreadFromServer('thread-hist-2');

      const state = useChatStore.getState();
      expect(state.currentThreadId).toBe('thread-hist-2');
      expect(state.threads['thread-hist-2']?.title).toBe('Partial load');
      expect(state.messageCache['thread-hist-2']).toEqual([]);
      expect(state.isLoadingMessages).toBe(false);
    });

    it('falls back to a stub thread when getThread fails', async () => {
      jest.spyOn(apiService, 'getThread').mockRejectedValue(new Error('Not found'));
      jest.spyOn(apiService, 'getThreadMessages').mockRejectedValue(new Error('Not found'));

      await useChatStore.getState().loadThreadFromServer('thread-missing');

      const state = useChatStore.getState();
      expect(state.currentThreadId).toBe('thread-missing');
      expect(state.threads['thread-missing']?.title).toBe('Conversation');
      expect(state.messageCache['thread-missing']).toEqual([]);
      expect(state.isLoadingMessages).toBe(false);
    });
  });
});
