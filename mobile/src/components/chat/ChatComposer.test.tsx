/**
 * Tests for ChatComposer component
 */

import React from 'react';
import {
  render as rtlRender,
  screen,
  fireEvent,
  act,
  waitFor,
} from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import type {
  PermissionResponse,
  PermissionStatus,
} from 'expo-modules-core';
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  launchImageLibraryAsync: jest.fn().mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///test/image.jpg', type: 'image', fileName: 'test.jpg' }],
  }),
  launchCameraAsync: jest.fn().mockResolvedValue({
    canceled: false,
    assets: [{ uri: 'file:///test/photo.jpg', type: 'image', fileName: 'photo.jpg' }],
  }),
}));

jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  documentDirectory: 'file:///documents/',
  downloadAsync: jest.fn().mockResolvedValue({ uri: 'file:///cache/download.png', status: 200 }),
  deleteAsync: jest.fn().mockResolvedValue(undefined),
  readAsStringAsync: jest.fn(),
  EncodingType: { Base64: 'base64' },
}));

import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { ChatComposer } from './ChatComposer';
import { ChatStatus } from '../../types';
import { apiService } from '../../services/api';

const speech = jest.mocked(ExpoSpeechRecognitionModule);

/**
 * `PermissionStatus` is a string enum in `expo-modules-core`, but importing it
 * as a value loads Expo's native EventEmitter, which has no host under Jest.
 */
// SAFETY: these are the enum's own member values.
const GRANTED_STATUS = 'granted' as PermissionStatus;
const DENIED_STATUS = 'denied' as PermissionStatus;

const GRANTED: PermissionResponse = {
  status: GRANTED_STATUS,
  granted: true,
  canAskAgain: true,
  expires: 'never',
};
const DENIED: PermissionResponse = {
  status: DENIED_STATUS,
  granted: false,
  canAskAgain: false,
  expires: 'never',
};
const eventHook = jest.mocked(useSpeechRecognitionEvent);

/**
 * The composer reads the real bottom inset, so every render needs a provider
 * with metrics — a notched phone here, so the inset is non-zero.
 */
const SafeAreaWrapper: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <SafeAreaProvider
    initialMetrics={{
      frame: { x: 0, y: 0, width: 390, height: 844 },
      insets: { top: 47, left: 0, right: 0, bottom: 34 },
    }}
  >
    {children}
  </SafeAreaProvider>
);

const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: SafeAreaWrapper });

type Listener = (event: unknown) => void;
let speechListeners: Record<string, Listener>;

/** Drive a native speech event into whatever composer is currently mounted. */
function fireSpeechEvent(name: string, payload?: unknown): void {
  act(() => {
    speechListeners[name]?.(payload);
  });
}

describe('ChatComposer', () => {
  const mockOnSendMessage = jest.fn<Promise<boolean>, unknown[]>();
  const mockOnStop = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockOnSendMessage.mockResolvedValue(true);
    speechListeners = {};
    eventHook.mockImplementation((name, listener) => {
      // SAFETY: `listener` is the hook's handler for the single event `name`,
      // and each test fires that event's own payload shape. The union of
      // per-event listener types cannot express that pairing, so the payload is
      // handed over as `never`.
      speechListeners[name] = (event) => listener(event as never);
    });
    speech.isRecognitionAvailable.mockReturnValue(true);
    speech.getPermissionsAsync.mockResolvedValue(GRANTED);
    speech.requestPermissionsAsync.mockResolvedValue(GRANTED);
  });

  describe('Rendering', () => {
    it('pads the bottom by the real safe-area inset, not a hardcoded platform value', () => {
      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

      const container = screen.getByTestId('composer-container');
      expect(StyleSheet.flatten(container.props.style).paddingBottom).toBe(34 + 8);
    });

    it('leaves the safe-area inset to the tab bar when it sits above one', () => {
      render(
        <BottomTabBarHeightContext.Provider value={83}>
          <ChatComposer status="connected" onSendMessage={mockOnSendMessage} />
        </BottomTabBarHeightContext.Provider>
      );

      const container = screen.getByTestId('composer-container');
      expect(StyleSheet.flatten(container.props.style).paddingBottom).toBe(8);
    });

    it('renders input field', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      expect(screen.getByPlaceholderText('Type a message...')).toBeTruthy();
    });

    it('shows placeholder when disconnected', () => {
      render(
        <ChatComposer
          status="disconnected"
          onSendMessage={mockOnSendMessage}
        />
      );
      expect(screen.getByPlaceholderText('Type a message...')).toBeTruthy();
    });

    it('shows connecting placeholder when connecting', () => {
      render(
        <ChatComposer
          status="connecting"
          onSendMessage={mockOnSendMessage}
        />
      );
      expect(screen.getByPlaceholderText('Type a message...')).toBeTruthy();
    });

    it('disables input when disabled prop is true', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
          disabled={true}
        />
      );
      const input = screen.getByPlaceholderText('Type a message...');
      expect(input.props.editable).toBe(false);
    });

    it('enables input when connected and not disabled', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
          disabled={false}
        />
      );
      const input = screen.getByPlaceholderText('Type a message...');
      expect(input.props.editable).toBe(true);
    });
  });

  describe('Send button', () => {
    it('calls onSendMessage when text is entered and button pressed', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Hello world');
      
      const sendButton = screen.getByTestId('send-button');
      fireEvent.press(sendButton);
      
      expect(mockOnSendMessage).toHaveBeenCalledTimes(1);
      expect(mockOnSendMessage).toHaveBeenCalledWith(
        [{ type: 'text', text: 'Hello world' }],
        'Hello world',
        undefined
      );
    });

    it('clears input after sending', async () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Hello');
      
      const sendButton = screen.getByTestId('send-button');
      fireEvent.press(sendButton);
      
      await waitFor(() => expect(input.props.value).toBe(''));
    });

    it('keeps the draft when the message could not be sent', async () => {
      mockOnSendMessage.mockResolvedValue(false);
      render(<ChatComposer status="disconnected" onSendMessage={mockOnSendMessage} />);

      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Hello');
      fireEvent.press(screen.getByRole('button', { name: 'Send message' }));

      await waitFor(() => expect(mockOnSendMessage).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Send message' }).props.accessibilityState).toMatchObject({ busy: false })
      );
      expect(input.props.value).toBe('Hello');
    });

    it('keeps the draft and does not throw when the send rejects', async () => {
      mockOnSendMessage.mockRejectedValue(new Error('Send failed'));
      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Hello');
      fireEvent.press(screen.getByTestId('send-button'));

      await waitFor(() =>
        expect(screen.getByTestId('send-button').props.accessibilityState).toMatchObject({ busy: false })
      );
      expect(input.props.value).toBe('Hello');
    });

    it('ignores a second tap while a send is in flight', async () => {
      let finish: (sent: boolean) => void = () => {};
      mockOnSendMessage.mockReturnValue(
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
      );
      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

      fireEvent.changeText(screen.getByPlaceholderText('Type a message...'), 'Hello');
      fireEvent.press(screen.getByTestId('send-button'));
      fireEvent.press(screen.getByTestId('send-button'));

      expect(mockOnSendMessage).toHaveBeenCalledTimes(1);
      await act(async () => {
        finish(true);
      });
    });

    it('does not send while a reply is streaming', () => {
      render(<ChatComposer status="streaming" onSendMessage={mockOnSendMessage} />);

      fireEvent.changeText(screen.getByPlaceholderText('Type a message...'), 'Hello');
      fireEvent.press(screen.getByTestId('send-button'));

      expect(mockOnSendMessage).not.toHaveBeenCalled();
    });

    it('labels the send button for screen readers', () => {
      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

      expect(screen.getByRole('button', { name: 'Send message' })).toBeTruthy();
    });

    it('dismisses keyboard after sending', () => {
      // We can't easily mock Keyboard.dismiss, so just verify no error occurs
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Test message');
      
      const sendButton = screen.getByTestId('send-button');
      fireEvent.press(sendButton);
      
      // Verify message was sent (keyboard dismiss is called after)
      expect(mockOnSendMessage).toHaveBeenCalled();
    });

    it('trims whitespace from message', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, '  Hello world  ');
      
      const sendButton = screen.getByTestId('send-button');
      fireEvent.press(sendButton);
      
      expect(mockOnSendMessage).toHaveBeenCalledWith(
        [{ type: 'text', text: 'Hello world' }],
        'Hello world',
        undefined
      );
    });

    it('does not send when text is only whitespace', () => {
      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
        />
      );
      
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, '   ');
      
      const sendButton = screen.getByTestId('send-button');
      fireEvent.press(sendButton);
      
      expect(mockOnSendMessage).not.toHaveBeenCalled();
    });
  });

  describe('Stop button', () => {
    it('calls onStop when stop button pressed', () => {
      render(
        <ChatComposer
          status="loading"
          onSendMessage={mockOnSendMessage}
          onStop={mockOnStop}
        />
      );
      
      const stopButton = screen.getByRole('button', { name: 'Stop generating' });
      fireEvent.press(stopButton);
      
      expect(mockOnStop).toHaveBeenCalledTimes(1);
    });

    it('does not show stop button when onStop is not provided', () => {
      render(
        <ChatComposer
          status="loading"
          onSendMessage={mockOnSendMessage}
        />
      );
      expect(screen.queryByTestId('stop-button')).toBeNull();
      expect(screen.getByTestId('send-button')).toBeTruthy();
    });
  });

  describe('Voice input', () => {
    const renderComposer = () =>
      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

    it('renders an idle mic button', () => {
      renderComposer();
      const mic = screen.getByLabelText('Start voice input');
      expect(mic.props.accessibilityState.selected).toBe(false);
      expect(screen.queryByTestId('voice-recording-banner')).toBeNull();
    });

    it('starts the recognizer when the mic is pressed', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));

      await waitFor(() => expect(speech.start).toHaveBeenCalled());
    });

    it('shows the recording affordance and marks the mic selected while listening', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());

      fireSpeechEvent('start');

      expect(screen.getByTestId('voice-recording-banner')).toBeTruthy();
      const mic = screen.getByLabelText('Stop voice input');
      expect(mic.props.accessibilityState.selected).toBe(true);
      expect(screen.getByTestId('voice-stop-button')).toBeTruthy();
    });

    it('shows live interim text while listening', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');

      fireSpeechEvent('result', {
        isFinal: false,
        results: [{ transcript: 'add a scene', confidence: 0, segments: [] }],
      });

      expect(screen.getByTestId('voice-interim-transcript').props.children).toBe('add a scene');
    });

    it('appends the final transcript to text the user already typed', async () => {
      renderComposer();
      const input = screen.getByPlaceholderText('Type a message...');
      fireEvent.changeText(input, 'Please ');

      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');
      fireSpeechEvent('result', {
        isFinal: true,
        results: [{ transcript: 'add a scene', confidence: 1, segments: [] }],
      });

      expect(input.props.value).toBe('Please add a scene');
    });

    it('uses the transcript alone when the composer was empty', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');
      fireSpeechEvent('result', {
        isFinal: true,
        results: [{ transcript: 'add a scene', confidence: 1, segments: [] }],
      });

      expect(screen.getByPlaceholderText('Type a message...').props.value).toBe('add a scene');
    });

    it('stops listening when the mic is pressed again', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');

      fireEvent.press(screen.getByTestId('mic-button'));

      expect(speech.stop).toHaveBeenCalled();
      expect(screen.queryByTestId('voice-recording-banner')).toBeNull();
    });

    it('stops listening when the message is sent', async () => {
      renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');
      fireSpeechEvent('result', {
        isFinal: true,
        results: [{ transcript: 'add a scene', confidence: 1, segments: [] }],
      });

      fireEvent.press(screen.getByTestId('send-button'));

      expect(speech.stop).toHaveBeenCalled();
      expect(mockOnSendMessage).toHaveBeenCalled();
    });

    it('aborts the recognizer when the composer unmounts', async () => {
      const { unmount } = renderComposer();
      fireEvent.press(screen.getByTestId('mic-button'));
      await waitFor(() => expect(speech.start).toHaveBeenCalled());
      fireSpeechEvent('start');

      unmount();

      expect(speech.abort).toHaveBeenCalled();
    });

    it('presents the mic as unavailable when there is no recognizer', () => {
      speech.isRecognitionAvailable.mockReturnValue(false);
      renderComposer();

      const mic = screen.getByLabelText('Voice input unavailable');
      expect(mic.props.accessibilityState.disabled).toBe(true);
      fireEvent.press(mic);
      expect(speech.start).not.toHaveBeenCalled();
    });

    it('surfaces a denied permission instead of recording', async () => {
      speech.getPermissionsAsync.mockResolvedValue(DENIED);
      speech.requestPermissionsAsync.mockResolvedValue(DENIED);
      renderComposer();

      fireEvent.press(screen.getByTestId('mic-button'));

      await waitFor(() => expect(screen.getByTestId('voice-error-message')).toBeTruthy());
      expect(speech.start).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Voice input unavailable')).toBeTruthy();
    });
  });

  describe('Status handling', () => {
    // Spelled out rather than derived from the composer's own condition, so a
    // change to that condition shows up here instead of following it.
    const buttonForStatus = {
      disconnected: 'send-button',
      connecting: 'send-button',
      connected: 'send-button',
      reconnecting: 'send-button',
      disconnecting: 'send-button',
      failed: 'send-button',
      loading: 'stop-button',
      streaming: 'stop-button',
      error: 'send-button',
      stopping: 'send-button',
    } satisfies Record<ChatStatus, 'send-button' | 'stop-button'>;

    // SAFETY: the object above satisfies Record<ChatStatus, …>, so its keys are
    // exactly the ChatStatus members.
    for (const status of Object.keys(buttonForStatus) as ChatStatus[]) {
      const expected = buttonForStatus[status];
      const absent = expected === 'send-button' ? 'stop-button' : 'send-button';

      it(`shows the ${expected} for status: ${status}`, () => {
        render(
          <ChatComposer
            status={status}
            onSendMessage={mockOnSendMessage}
            onStop={mockOnStop}
          />
        );
        expect(screen.getByTestId(expected)).toBeTruthy();
        expect(screen.queryByTestId(absent)).toBeNull();
      });
    }
  });

  describe('Attachments and externalFiles', () => {
    it('sends externalFiles when provided and clears them on success', async () => {
      const onExternalFilesChange = jest.fn();
      const externalFiles = [
        {
          name: 'shot.png',
          type: 'image/png',
          dataUri: 'data:image/png;base64,Zm9v',
        },
      ];

      render(
        <ChatComposer
          status="connected"
          onSendMessage={mockOnSendMessage}
          externalFiles={externalFiles}
          onExternalFilesChange={onExternalFilesChange}
        />
      );

      await act(async () => {
        fireEvent.press(screen.getByTestId('send-button'));
      });

      expect(mockOnSendMessage).toHaveBeenCalledWith(
        [
          {
            type: 'image_url',
            image: { type: 'image', uri: 'data:image/png;base64,Zm9v' },
          },
        ],
        '',
        undefined
      );
      expect(onExternalFilesChange).toHaveBeenCalledWith([]);
    });

    it('requests base64 for camera photos and sends the dataUri', async () => {
      jest
        .mocked(ImagePicker.requestCameraPermissionsAsync)
        .mockResolvedValueOnce({ status: 'granted', granted: true, canAskAgain: true, expires: 'never' } as never);
      const launchCamera = jest.mocked(ImagePicker.launchCameraAsync);
      launchCamera.mockResolvedValueOnce({
        canceled: false,
        assets: [
          {
            uri: 'file:///tmp/camera.jpg',
            mimeType: 'image/jpeg',
            fileName: 'camera.jpg',
            fileSize: 123,
            base64: 'cGhvdG8=',
            width: 100,
            height: 100,
            assetId: null,
            type: 'image',
          },
        ],
      });

      render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

      fireEvent.press(screen.getByLabelText('Attach file'));
      await act(async () => {
        fireEvent.press(screen.getByLabelText('Take photo'));
      });

      expect(launchCamera).toHaveBeenCalledWith(
        expect.objectContaining({ base64: true })
      );

      await act(async () => {
        fireEvent.press(screen.getByTestId('send-button'));
      });

      expect(mockOnSendMessage).toHaveBeenCalledWith(
        [
          {
            type: 'image_url',
            image: { type: 'image', uri: 'data:image/jpeg;base64,cGhvdG8=' },
          },
        ],
        '',
        undefined
      );
    });

    it('uploads picked documents and sends an asset:// ref instead of file://', async () => {
      const uploadSpy = jest
        .spyOn(apiService, 'uploadAsset')
        .mockResolvedValueOnce({ id: 'doc-asset-1' } as never);
      const getDocument = jest.mocked(DocumentPicker.getDocumentAsync);
      getDocument.mockResolvedValueOnce({
        canceled: false,
        assets: [
          {
            uri: 'file:///tmp/report.pdf',
            name: 'report.pdf',
            mimeType: 'application/pdf',
            size: 2048,
            lastModified: 0,
          },
        ],
      });

      try {
        render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

        fireEvent.press(screen.getByLabelText('Attach file'));
        await act(async () => {
          fireEvent.press(screen.getByLabelText('Choose file'));
        });

        expect(uploadSpy).toHaveBeenCalledWith({
          uri: 'file:///tmp/report.pdf',
          name: 'report.pdf',
          contentType: 'application/pdf',
          parentId: '',
        });

        await act(async () => {
          fireEvent.press(screen.getByTestId('send-button'));
        });

        expect(mockOnSendMessage).toHaveBeenCalledWith(
          [
            {
              type: 'document',
              document: {
                type: 'document',
                uri: 'asset://doc-asset-1.pdf',
                title: 'report.pdf',
              },
            },
          ],
          '',
          undefined
        );
      } finally {
        uploadSpy.mockRestore();
      }
    });

    it('falls back to base64 data URI when upload fails and readAsStringAsync succeeds', async () => {
      const uploadSpy = jest
        .spyOn(apiService, 'uploadAsset')
        .mockRejectedValueOnce(new Error('Upload failed'));
      jest.mocked(FileSystem.readAsStringAsync).mockResolvedValueOnce('JVBERi0=');
      const getDocument = jest.mocked(DocumentPicker.getDocumentAsync);
      getDocument.mockResolvedValueOnce({
        canceled: false,
        assets: [
          {
            uri: 'file:///tmp/report.pdf',
            name: 'report.pdf',
            mimeType: 'application/pdf',
            size: 2048,
            lastModified: 0,
          },
        ],
      });

      try {
        render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

        fireEvent.press(screen.getByLabelText('Attach file'));
        await act(async () => {
          fireEvent.press(screen.getByLabelText('Choose file'));
        });

        await act(async () => {
          fireEvent.press(screen.getByTestId('send-button'));
        });

        expect(mockOnSendMessage).toHaveBeenCalledWith(
          [
            {
              type: 'document',
              document: {
                type: 'document',
                uri: 'data:application/pdf;base64,JVBERi0=',
                title: 'report.pdf',
              },
            },
          ],
          '',
          undefined
        );
      } finally {
        uploadSpy.mockRestore();
      }
    });

    it('alerts and does not attach local file:// URI when upload and read both fail', async () => {
      const uploadSpy = jest
        .spyOn(apiService, 'uploadAsset')
        .mockRejectedValueOnce(new Error('Upload failed'));
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      jest
        .mocked(FileSystem.readAsStringAsync)
        .mockRejectedValueOnce(new Error('Read failed'));
      const getDocument = jest.mocked(DocumentPicker.getDocumentAsync);
      getDocument.mockResolvedValueOnce({
        canceled: false,
        assets: [
          {
            uri: 'file:///tmp/report.pdf',
            name: 'report.pdf',
            mimeType: 'application/pdf',
            size: 2048,
            lastModified: 0,
          },
        ],
      });

      try {
        render(<ChatComposer status="connected" onSendMessage={mockOnSendMessage} />);

        fireEvent.press(screen.getByLabelText('Attach file'));
        await act(async () => {
          fireEvent.press(screen.getByLabelText('Choose file'));
        });

        expect(alertSpy).toHaveBeenCalledWith(
          'Attachment failed',
          expect.stringMatching(/could not upload/i)
        );
        expect(screen.getByTestId('send-button').props.accessibilityState.disabled).toBe(true);
      } finally {
        uploadSpy.mockRestore();
        alertSpy.mockRestore();
      }
    });
  });
});
