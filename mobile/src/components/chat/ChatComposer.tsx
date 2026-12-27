/**
 * Chat composer component with input field, send button, file attachments,
 * and a mode selector for chat / image / video generation.
 */

import React, { useState, useCallback, useContext, useMemo, useEffect, useRef } from 'react';
import {
  View,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Keyboard,
  ScrollView,
  Modal,
  Text,
  Alert,
  AccessibilityInfo,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BottomTabBarHeightContext } from '@react-navigation/bottom-tabs';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { MessageContent, ChatStatus } from '../../types';
import { DroppedFile } from '../../types/chat.types';
import { useTheme } from '../../hooks/useTheme';
import { useFileHandling, makeMessageContent } from '../../hooks/useFileHandling';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { apiService } from '../../services/api';
import { FilePreview } from './FilePreview';
import { HIT_SLOP } from '../../utils/tokens';
import {
  useMediaGenerationStore,
  resolveImageSize,
  IMAGE_ASPECT_RATIOS,
  IMAGE_RESOLUTIONS,
  IMAGE_VARIATIONS,
  VIDEO_ASPECT_RATIOS,
  VIDEO_RESOLUTIONS,
  VIDEO_DURATIONS,
} from '../../stores/MediaGenerationStore';
import type {
  MediaMode,
  MediaGenerationRequest,
} from '../../stores/MediaGenerationStore';

interface ChatComposerProps {
  status: ChatStatus;
  /** Resolves `true` when the message went out. The draft is kept otherwise. */
  onSendMessage: (content: MessageContent[], text: string, mediaGeneration?: MediaGenerationRequest) => Promise<boolean>;
  onStop?: () => void;
  disabled?: boolean;
  onAttachmentPress?: () => void;
  externalFiles?: DroppedFile[];
  onExternalFilesChange?: (files: DroppedFile[]) => void;
}

const MODE_CONFIG: { mode: MediaMode; icon: keyof typeof Ionicons.glyphMap; label: string }[] = [
  { mode: 'chat', icon: 'chatbubble-outline', label: 'Chat' },
  { mode: 'image', icon: 'image-outline', label: 'Image' },
  { mode: 'video', icon: 'videocam-outline', label: 'Video' },
];

export const ChatComposer: React.FC<ChatComposerProps> = ({
  status,
  onSendMessage,
  onStop,
  disabled = false,
  onAttachmentPress,
  externalFiles,
  onExternalFilesChange,
}) => {
  const [text, setText] = useState('');
  const [showAttachmentMenu, setShowAttachmentMenu] = useState(false);
  const [showParamMenu, setShowParamMenu] = useState<string | null>(null);
  // A send in flight. The ref blocks a second tap in the same frame, before
  // the state update has re-rendered the button as disabled.
  const [isSending, setIsSending] = useState(false);
  const sendingRef = useRef(false);
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  // Inside the tab navigator the tab bar already clears the home indicator,
  // so the composer only pads it when the chat fills the screen.
  const tabBarHeight = useContext(BottomTabBarHeightContext);
  const bottomInset = tabBarHeight === undefined ? insets.bottom : 0;
  const { droppedFiles, addDroppedFiles, removeFile, clearFiles } = useFileHandling();

  const mode = useMediaGenerationStore((s) => s.mode);
  const setMode = useMediaGenerationStore((s) => s.setMode);
  const imageParams = useMediaGenerationStore((s) => s.image);
  const setImageParams = useMediaGenerationStore((s) => s.setImageParams);
  const videoParams = useMediaGenerationStore((s) => s.video);
  const setVideoParams = useMediaGenerationStore((s) => s.setVideoParams);

  // Dictation appends to what the user already typed — never replaces it.
  const appendTranscript = useCallback((transcript: string) => {
    setText((previous) => {
      const trimmedEnd = previous.replace(/\s+$/, '');
      return trimmedEnd.length === 0 ? transcript : `${trimmedEnd} ${transcript}`;
    });
  }, []);

  const {
    isListening,
    isAvailable: voiceAvailable,
    interimTranscript,
    errorMessage: voiceError,
    start: startVoice,
    stop: stopVoice,
  } = useVoiceInput({ onTranscript: appendTranscript });

  const wasListening = useRef(false);
  useEffect(() => {
    if (isListening === wasListening.current) {
      return;
    }
    wasListening.current = isListening;
    // Screen readers get no signal from the color/pulse change alone.
    AccessibilityInfo.announceForAccessibility(
      isListening ? 'Recording. Speak now.' : 'Recording stopped.'
    );
  }, [isListening]);

  useEffect(() => {
    if (voiceError) {
      AccessibilityInfo.announceForAccessibility(voiceError);
    }
  }, [voiceError]);

  const handleMicPress = useCallback(() => {
    if (isListening) {
      stopVoice();
    } else {
      void startVoice();
    }
  }, [isListening, startVoice, stopVoice]);

  const files = externalFiles ?? droppedFiles;
  const hasFiles = files.length > 0;

  const isGenerating = status === 'loading' || status === 'streaming';
  const isMediaMode = mode === 'image' || mode === 'video';
  const isBusy = isSending || isGenerating || status === 'stopping';
  const canSend = !disabled && !isBusy && (text.trim().length > 0 || hasFiles);

  const placeholder = useMemo(() => {
    if (mode === 'image') {return 'Describe the image you want to generate...';}
    if (mode === 'video') {return 'Describe the video you want to create...';}
    return 'Type a message...';
  }, [mode]);

  const buildMediaGeneration = useCallback((): MediaGenerationRequest | undefined => {
    if (mode === 'chat') {return undefined;}
    if (mode === 'image') {
      const { width, height } = resolveImageSize(imageParams.resolution, imageParams.aspectRatio);
      return {
        mode: 'image',
        width,
        height,
        aspect_ratio: imageParams.aspectRatio,
        resolution: imageParams.resolution,
        variations: imageParams.variations,
      };
    }
    if (mode === 'video') {
      return {
        mode: 'video',
        aspect_ratio: videoParams.aspectRatio,
        resolution: videoParams.resolution,
        duration: videoParams.duration,
      };
    }
    return undefined;
  }, [mode, imageParams, videoParams]);

  const handleSend = useCallback(async () => {
    if (!canSend || sendingRef.current) {return;}

    stopVoice();

    const trimmedText = text.trim();
    const content: MessageContent[] = [];

    if (hasFiles) {
      const fileContents = files.map(makeMessageContent);
      content.push(...fileContents);
    }

    if (trimmedText) {
      content.push({ type: 'text', text: trimmedText } as MessageContent);
    }

    sendingRef.current = true;
    setIsSending(true);
    let sent = false;
    try {
      sent = await onSendMessage(content, trimmedText, buildMediaGeneration());
    } catch (error) {
      console.error('Failed to send message:', error);
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }

    // A failed send keeps the draft so the user can retry it.
    if (!sent) {return;}

    // Text typed while the send was in flight is a new draft; keep it.
    setText((current) => (current.trim() === trimmedText ? '' : current));

    if (externalFiles && onExternalFilesChange) {
      onExternalFilesChange([]);
    } else {
      clearFiles();
    }

    Keyboard.dismiss();
  }, [canSend, text, hasFiles, files, onSendMessage, buildMediaGeneration, externalFiles, onExternalFilesChange, clearFiles, stopVoice]);

  const handleStop = useCallback(() => {
    onStop?.();
  }, [onStop]);

  const handleRemoveFile = useCallback((index: number) => {
    if (externalFiles && onExternalFilesChange) {
      const newFiles = externalFiles.filter((_, i) => i !== index);
      onExternalFilesChange(newFiles);
    } else {
      removeFile(index);
    }
  }, [externalFiles, onExternalFilesChange, removeFile]);

  const addFilesToState = useCallback((newFiles: DroppedFile[]) => {
    if (externalFiles && onExternalFilesChange) {
      onExternalFilesChange([...externalFiles, ...newFiles]);
    } else {
      addDroppedFiles(newFiles);
    }
  }, [externalFiles, onExternalFilesChange, addDroppedFiles]);

  const handleAttachmentPress = useCallback(() => {
    if (onAttachmentPress) {
      onAttachmentPress();
    } else {
      setShowAttachmentMenu(true);
    }
  }, [onAttachmentPress]);

  const handleTakePhoto = useCallback(async () => {
    setShowAttachmentMenu(false);
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permission required', 'Camera access is needed to take photos.');
      return;
    }
    try {
      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        quality: 0.8,
        base64: true,
      });
      if (!result.canceled && result.assets.length > 0) {
        const asset = result.assets[0];
        const mimeType = asset.mimeType || 'image/jpeg';
        addFilesToState([{
          name: asset.fileName || `photo_${Date.now()}.jpg`,
          type: mimeType,
          size: asset.fileSize || 0,
          uri: asset.uri,
          dataUri: asset.base64 ? `data:${mimeType};base64,${asset.base64}` : undefined,
        }]);
      }
    } catch (error) {
      console.error('[handleTakePhoto] Error launching camera:', error);
    }
  }, [addFilesToState]);

  const handlePickImage = useCallback(async () => {
    setShowAttachmentMenu(false);
    await new Promise(resolve => setTimeout(resolve, 300));
    let { status } = await ImagePicker.getMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      const result = await ImagePicker.requestMediaLibraryPermissionsAsync();
      status = result.status;
    }
    if (status !== 'granted') {
      Alert.alert('Permission required', 'Photo library access is needed to select photos.');
      return;
    }
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'],
        allowsMultipleSelection: true,
        quality: 0.8,
        base64: true,
      });
      if (!result.canceled && result.assets.length > 0) {
        const newFiles: DroppedFile[] = result.assets.map((asset: ImagePicker.ImagePickerAsset) => {
          const mimeType = asset.mimeType || 'image/jpeg';
          return {
            name: asset.fileName || `media_${Date.now()}.${mimeType.split('/')[1] || 'jpg'}`,
            type: mimeType,
            size: asset.fileSize || 0,
            uri: asset.uri,
            dataUri: asset.base64 ? `data:${mimeType};base64,${asset.base64}` : undefined,
          };
        });
        addFilesToState(newFiles);
      }
    } catch (error) {
      console.error('[handlePickImage] Error launching picker:', error);
    }
  }, [addFilesToState]);

  const handlePickDocument = useCallback(async () => {
    setShowAttachmentMenu(false);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled || result.assets.length === 0) {
        return;
      }

      const newFiles: DroppedFile[] = [];
      let failedCount = 0;

      for (const asset of result.assets) {
        const mimeType = asset.mimeType || 'application/octet-stream';
        try {
          const uploaded = await apiService.uploadAsset({
            uri: asset.uri,
            name: asset.name,
            contentType: mimeType,
            parentId: '',
          });
          const dotIndex = asset.name.lastIndexOf('.');
          const ext = dotIndex > 0 ? asset.name.slice(dotIndex + 1).toLowerCase() : '';
          const assetUri = ext ? `asset://${uploaded.id}.${ext}` : `asset://${uploaded.id}`;
          newFiles.push({
            name: asset.name,
            type: mimeType,
            size: asset.size || 0,
            uri: assetUri,
          });
        } catch (uploadError) {
          if (typeof FileSystem.readAsStringAsync === 'function') {
            try {
              const base64 = await FileSystem.readAsStringAsync(asset.uri, {
                encoding: FileSystem.EncodingType?.Base64 ?? 'base64',
              });
              newFiles.push({
                name: asset.name,
                type: mimeType,
                size: asset.size || 0,
                dataUri: `data:${mimeType};base64,${base64}`,
              });
              continue;
            } catch (readError) {
              console.error('[handlePickDocument] Fallback read failed:', readError);
            }
          }
          console.error('[handlePickDocument] Upload failed:', uploadError);
          failedCount += 1;
        }
      }

      if (newFiles.length > 0) {
        addFilesToState(newFiles);
      }
      if (failedCount > 0) {
        Alert.alert(
          'Attachment failed',
          failedCount === 1
            ? 'Could not upload the selected file. Please try again.'
            : `${failedCount} files could not be uploaded. Please try again.`
        );
      }
    } catch (error) {
      console.error('[handlePickDocument] Error picking document:', error);
    }
  }, [addFilesToState]);

  const renderParamChip = (
    label: string,
    value: string,
    paramKey: string,
  ) => (
    <TouchableOpacity
      key={paramKey}
      style={[
        styles.paramChip,
        { backgroundColor: colors.primaryLight, borderColor: colors.border },
      ]}
      onPress={() => setShowParamMenu(paramKey)}
      activeOpacity={0.7}
      hitSlop={HIT_SLOP}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      accessibilityHint="Opens the options for this setting"
    >
      <Text style={[styles.paramChipLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[styles.paramChipValue, { color: colors.text }]}>{value}</Text>
      <Ionicons name="chevron-down" size={12} color={colors.textTertiary} />
    </TouchableOpacity>
  );

  const renderParamPicker = (
    paramKey: string,
    title: string,
    options: { label: string; value: string | number }[],
    currentValue: string | number,
    onSelect: (value: string | number) => void,
  ) => (
    <Modal
      visible={showParamMenu === paramKey}
      transparent
      animationType="fade"
      onRequestClose={() => setShowParamMenu(null)}
    >
      <View style={styles.paramModalContainer}>
        <TouchableOpacity
          style={styles.paramModalBackdrop}
          activeOpacity={1}
          onPress={() => setShowParamMenu(null)}
        />
        <View style={[styles.paramModalContent, shadows.large, { backgroundColor: colors.surface }]}>
          <Text style={[styles.paramModalTitle, { color: colors.text }]}>{title}</Text>
          <ScrollView style={styles.paramModalScroll}>
            {options.map((opt) => {
              const isSelected = opt.value === currentValue;
              return (
                <TouchableOpacity
                  key={String(opt.value)}
                  style={[
                    styles.paramModalOption,
                    isSelected && { backgroundColor: colors.primaryLight },
                  ]}
                  onPress={() => {
                    onSelect(opt.value);
                    setShowParamMenu(null);
                  }}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel={opt.label}
                  accessibilityState={{ selected: isSelected }}
                >
                  <Text style={[
                    styles.paramModalOptionText,
                    { color: isSelected ? colors.primary : colors.text },
                    isSelected && { fontWeight: '600' },
                  ]}>
                    {opt.label}
                  </Text>
                  {isSelected && (
                    <Ionicons name="checkmark" size={18} color={colors.primary} />
                  )}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );

  return (
    <View
      testID="composer-container"
      style={[
        styles.container,
        {
          backgroundColor: colors.surfaceHeader,
          paddingBottom: bottomInset + 8,
        },
      ]}
    >
      {/* Mode selector: one segmented track, the selected mode tinted. */}
      <View
        style={[styles.modeRow, { backgroundColor: colors.inputBg }]}
        accessibilityRole="tablist"
      >
        {MODE_CONFIG.map(({ mode: m, icon, label }) => {
          const isActive = mode === m;
          return (
            <TouchableOpacity
              key={m}
              style={[
                styles.modeTab,
                isActive && { backgroundColor: colors.primaryMuted },
              ]}
              onPress={() => setMode(m)}
              activeOpacity={0.7}
              accessibilityRole="tab"
              accessibilityState={{ selected: isActive }}
              accessibilityLabel={`${label} mode`}
            >
              <Ionicons
                name={icon}
                size={14}
                color={isActive ? colors.primary : colors.textTertiary}
              />
              <Text style={[
                styles.modeTabText,
                { color: isActive ? colors.primary : colors.textSecondary },
                isActive && { fontWeight: '600' },
              ]}>
                {label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {/* Media parameter chips */}
      {mode === 'image' && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.paramRow}
          contentContainerStyle={styles.paramRowContent}
        >
          {renderParamChip('Ratio', imageParams.aspectRatio, 'imageAspect')}
          {renderParamChip('Res', imageParams.resolution, 'imageRes')}
          {renderParamChip('Count', String(imageParams.variations), 'imageVariations')}
        </ScrollView>
      )}

      {mode === 'video' && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.paramRow}
          contentContainerStyle={styles.paramRowContent}
        >
          {renderParamChip('Ratio', videoParams.aspectRatio, 'videoAspect')}
          {renderParamChip('Res', videoParams.resolution, 'videoRes')}
          {renderParamChip('Duration', `${videoParams.duration}s`, 'videoDuration')}
        </ScrollView>
      )}

      {/* File previews */}
      {hasFiles && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.filePreviewContainer}
          contentContainerStyle={styles.filePreviewContent}
        >
          {files.map((file, index) => (
            <FilePreview
              key={`${file.name}-${index}`}
              file={file}
              onRemove={() => handleRemoveFile(index)}
            />
          ))}
        </ScrollView>
      )}

      {/* Recording state — announced, and readable without relying on color */}
      {isListening && (
        <View
          style={[styles.voiceBanner, { backgroundColor: colors.primaryLight, borderColor: colors.primary }]}
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          testID="voice-recording-banner"
        >
          <Ionicons name="radio-button-on" size={12} color={colors.error} />
          <Text style={[styles.voiceBannerLabel, { color: colors.text }]}>Recording</Text>
          <Text
            style={[styles.voiceBannerTranscript, { color: colors.textSecondary }]}
            numberOfLines={2}
            testID="voice-interim-transcript"
          >
            {interimTranscript || 'Listening…'}
          </Text>
          <TouchableOpacity
            onPress={stopVoice}
            accessibilityRole="button"
            accessibilityLabel="Stop recording"
            activeOpacity={0.7}
            testID="voice-stop-button"
            style={[styles.voiceStopButton, { backgroundColor: colors.error }]}
          >
            <Ionicons name="square" size={11} color="#FFFFFF" />
          </TouchableOpacity>
        </View>
      )}

      {voiceError && !isListening && (
        <Text
          style={[styles.voiceErrorText, { color: colors.textSecondary }]}
          accessibilityLiveRegion="polite"
          testID="voice-error-message"
        >
          {voiceError}
        </Text>
      )}

      <View style={[styles.inputContainer, { backgroundColor: colors.inputBg, borderColor: colors.border }]}>
        <TouchableOpacity
          style={styles.attachButton}
          onPress={handleAttachmentPress}
          disabled={disabled}
          hitSlop={HIT_SLOP}
          accessibilityLabel="Attach file"
          accessibilityRole="button"
        >
          <Ionicons
            name="add-circle-outline"
            size={24}
            color={disabled ? colors.textTertiary : colors.textSecondary}
          />
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            styles.micButton,
            isListening && { backgroundColor: colors.error },
          ]}
          onPress={handleMicPress}
          disabled={disabled || !voiceAvailable}
          hitSlop={HIT_SLOP}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityLabel={
            !voiceAvailable
              ? 'Voice input unavailable'
              : isListening
                ? 'Stop voice input'
                : 'Start voice input'
          }
          accessibilityState={{
            selected: isListening,
            busy: isListening,
            disabled: disabled || !voiceAvailable,
          }}
          testID="mic-button"
        >
          <Ionicons
            name={!voiceAvailable ? 'mic-off-outline' : isListening ? 'stop' : 'mic-outline'}
            size={22}
            color={
              isListening
                ? '#FFFFFF'
                : disabled || !voiceAvailable
                  ? colors.textTertiary
                  : colors.textSecondary
            }
          />
        </TouchableOpacity>

        <TextInput
          style={[styles.input, { color: colors.text }]}
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          placeholderTextColor={colors.textTertiary}
          multiline
          maxLength={10000}
          editable={!disabled}
          autoCorrect={true}
          autoCapitalize="sentences"
        />

        {isGenerating && onStop ? (
          <TouchableOpacity
            style={[styles.button, { backgroundColor: colors.error }]}
            onPress={handleStop}
            hitSlop={HIT_SLOP}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel="Stop generating"
            testID="stop-button"
          >
            <Ionicons name="square" size={14} color="#FFFFFF" />
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[
              styles.button,
              { backgroundColor: isMediaMode ? colors.accent : colors.primary },
              !canSend && [styles.buttonDisabled, { backgroundColor: colors.border }],
            ]}
            onPress={() => {
              void handleSend();
            }}
            disabled={!canSend}
            hitSlop={HIT_SLOP}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={isMediaMode ? `Generate ${mode}` : 'Send message'}
            accessibilityState={{ disabled: !canSend, busy: isSending }}
            testID="send-button"
          >
            {isMediaMode ? (
              <Ionicons name="sparkles" size={18} color={colors.textOnPrimary} />
            ) : (
              <Ionicons name="arrow-up" size={20} color={colors.textOnPrimary} />
            )}
          </TouchableOpacity>
        )}
      </View>

      {/* Parameter picker modals */}
      {renderParamPicker(
        'imageAspect',
        'Aspect ratio',
        IMAGE_ASPECT_RATIOS.map((a) => ({ label: a.label, value: a.id })),
        imageParams.aspectRatio,
        (v) => setImageParams({ aspectRatio: v as string }),
      )}
      {renderParamPicker(
        'imageRes',
        'Resolution',
        IMAGE_RESOLUTIONS.map((r) => ({ label: r, value: r })),
        imageParams.resolution,
        (v) => setImageParams({ resolution: v as typeof imageParams.resolution }),
      )}
      {renderParamPicker(
        'imageVariations',
        'Variations',
        IMAGE_VARIATIONS.map((n) => ({ label: `${n}`, value: n })),
        imageParams.variations,
        (v) => setImageParams({ variations: v as number }),
      )}
      {renderParamPicker(
        'videoAspect',
        'Aspect ratio',
        VIDEO_ASPECT_RATIOS.map((a) => ({ label: a.label, value: a.id })),
        videoParams.aspectRatio,
        (v) => setVideoParams({ aspectRatio: v as string }),
      )}
      {renderParamPicker(
        'videoRes',
        'Resolution',
        VIDEO_RESOLUTIONS.map((r) => ({ label: r, value: r })),
        videoParams.resolution,
        (v) => setVideoParams({ resolution: v as typeof videoParams.resolution }),
      )}
      {renderParamPicker(
        'videoDuration',
        'Duration',
        VIDEO_DURATIONS.map((d) => ({ label: `${d} seconds`, value: d })),
        videoParams.duration,
        (v) => setVideoParams({ duration: v as number }),
      )}

      {/* Attachment Menu Modal */}
      <Modal
        visible={showAttachmentMenu}
        transparent
        animationType="slide"
        onRequestClose={() => setShowAttachmentMenu(false)}
      >
        <View style={styles.modalContainer}>
          <TouchableOpacity
            style={styles.modalBackdrop}
            activeOpacity={1}
            onPress={() => setShowAttachmentMenu(false)}
          />

          <View
            style={[
              styles.attachmentMenu,
              shadows.large,
              { backgroundColor: colors.surface, paddingBottom: insets.bottom + 20 },
            ]}
          >
            <View style={[styles.menuHandle, { backgroundColor: colors.border }]} />
            <Text style={[styles.attachmentMenuTitle, { color: colors.text }]}>
              Add Attachment
            </Text>

            <TouchableOpacity
              style={[styles.attachmentMenuItem, { backgroundColor: colors.primaryLight }]}
              onPress={handleTakePhoto}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Take photo"
            >
              <View style={[styles.attachmentMenuIcon, { backgroundColor: colors.primaryMuted }]}>
                <Ionicons name="camera" size={22} color={colors.primary} />
              </View>
              <Text style={[styles.attachmentMenuText, { color: colors.text }]}>
                Take photo
              </Text>
              <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.attachmentMenuItem, { backgroundColor: colors.primaryLight }]}
              onPress={handlePickImage}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Photo library"
            >
              <View style={[styles.attachmentMenuIcon, { backgroundColor: colors.primaryMuted }]}>
                <Ionicons name="images" size={22} color={colors.primary} />
              </View>
              <Text style={[styles.attachmentMenuText, { color: colors.text }]}>
                Photo library
              </Text>
              <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.attachmentMenuItem, { backgroundColor: colors.primaryLight }]}
              onPress={handlePickDocument}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Choose file"
            >
              <View style={[styles.attachmentMenuIcon, { backgroundColor: colors.primaryMuted }]}>
                <Ionicons name="document" size={22} color={colors.primary} />
              </View>
              <Text style={[styles.attachmentMenuText, { color: colors.text }]}>
                Choose file
              </Text>
              <Ionicons name="chevron-forward" size={18} color={colors.textTertiary} />
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.attachmentMenuCancel, { backgroundColor: colors.background }]}
              onPress={() => setShowAttachmentMenu(false)}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
            >
              <Text style={[styles.attachmentMenuCancelText, { color: colors.textSecondary }]}>
                Cancel
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    paddingHorizontal: 12,
    paddingTop: 4,
    paddingBottom: 8,
  },
  modeRow: {
    flexDirection: 'row',
    alignSelf: 'flex-start',
    padding: 3,
    borderRadius: 10,
    marginBottom: 8,
  },
  modeTab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 8,
  },
  modeTabText: {
    fontSize: 13,
    fontWeight: '500',
  },
  paramRow: {
    marginBottom: 8,
  },
  paramRowContent: {
    gap: 6,
  },
  paramChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  paramChipLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  paramChipValue: {
    fontSize: 12,
    fontWeight: '600',
  },
  paramModalContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  paramModalBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  paramModalContent: {
    width: 260,
    maxHeight: 360,
    borderRadius: 16,
    paddingVertical: 16,
    paddingHorizontal: 8,
  },
  paramModalTitle: {
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 12,
    paddingHorizontal: 8,
  },
  paramModalScroll: {
    maxHeight: 280,
  },
  paramModalOption: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    marginHorizontal: 4,
    marginVertical: 1,
  },
  paramModalOptionText: {
    fontSize: 15,
    fontWeight: '400',
  },
  filePreviewContainer: {
    marginBottom: 8,
  },
  filePreviewContent: {
    paddingRight: 8,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 6,
    paddingRight: 4,
    paddingVertical: 4,
    minHeight: 44,
  },
  attachButton: {
    width: 36,
    height: 36,
    justifyContent: 'center',
    alignItems: 'center',
  },
  micButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  voiceBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 8,
  },
  voiceBannerLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  voiceBannerTranscript: {
    flex: 1,
    fontSize: 13,
  },
  voiceStopButton: {
    width: 24,
    height: 24,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  voiceErrorText: {
    fontSize: 12,
    marginBottom: 8,
    paddingHorizontal: 4,
  },
  input: {
    flex: 1,
    fontSize: 16,
    maxHeight: 120,
    minHeight: 42,
    paddingVertical: 8,
    paddingRight: 8,
  },
  button: {
    width: 34,
    height: 34,
    borderRadius: 17,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  modalContainer: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  attachmentMenu: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop: 12,
    paddingHorizontal: 16,
  },
  menuHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 16,
  },
  attachmentMenuTitle: {
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 16,
    letterSpacing: -0.3,
  },
  attachmentMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 14,
    marginBottom: 6,
  },
  attachmentMenuIcon: {
    width: 42,
    height: 42,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  attachmentMenuText: {
    fontSize: 16,
    fontWeight: '500',
    flex: 1,
  },
  attachmentMenuCancel: {
    marginTop: 8,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
  },
  attachmentMenuCancelText: {
    fontSize: 16,
    fontWeight: '600',
  },
});

export default ChatComposer;
