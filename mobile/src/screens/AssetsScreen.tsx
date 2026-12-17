import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  FlatList,
  StyleSheet,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  Alert,
  TextInput,
  Image,
  Dimensions,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { RouteProp, StackActions } from '@react-navigation/native';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { apiService, Asset } from '../services/api';
import { trpc } from '../trpc/client';
import { useAuthStore } from '../stores/AuthStore';
import type { RootStackParamList, TabScreenNavigationProp, TabScreenRouteProp } from '../navigation/types';
import { EmptyState, ErrorState, LoadingState } from '../components/ScreenState';
import { useTheme } from '../hooks/useTheme';
import { FONT_SIZE, SPACING } from '../utils/tokens';
import type { ThemeColors, ThemeShadows } from '../utils/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type AssetsScreenProps = {
  // The same screen is the Assets tab (the root folder) and, pushed on the
  // root stack, any folder below it.
  navigation: TabScreenNavigationProp<'Assets'>;
  route: TabScreenRouteProp<'Assets'> | RouteProp<RootStackParamList, 'AssetFolder'>;
};

const GRID_COLUMNS = 3;
const GRID_GAP = 10;
const GRID_PADDING = 16;

const assetIconName = (asset: Asset): keyof typeof Ionicons.glyphMap => {
  const contentType = asset.content_type;
  if (contentType === 'folder') {return 'folder';}
  if (contentType?.startsWith('image/')) {return 'image-outline';}
  if (contentType?.startsWith('video/')) {return 'film-outline';}
  if (contentType?.startsWith('audio/')) {return 'musical-notes-outline';}
  if (contentType?.startsWith('text/')) {return 'document-text-outline';}
  return 'document-outline';
};

/** A search result says what matched when it was not the name. */
type SearchedAsset = Asset & { match?: { field: string; snippet: string } | null };

const AssetCard = React.memo(function AssetCard({
  asset,
  size,
  colors,
  shadows,
  onPress,
  onLongPress,
}: {
  asset: SearchedAsset;
  size: number;
  colors: ThemeColors;
  shadows: ThemeShadows;
  onPress: (asset: Asset) => void;
  onLongPress: (asset: Asset) => void;
}) {
  const isFolder = asset.content_type === 'folder';
  const isImage = asset.content_type?.startsWith('image/');
  const isVideo = asset.content_type?.startsWith('video/');
  const thumb = apiService.resolveUrl(asset.thumb_url || (isImage ? asset.get_url : null));

  const handlePress = useCallback(() => onPress(asset), [onPress, asset]);
  const handleLongPress = useCallback(() => onLongPress(asset), [onLongPress, asset]);

  return (
    <TouchableOpacity
      style={[
        styles.card,
        shadows.small,
        {
          width: size,
          backgroundColor: colors.cardBg,
          borderColor: colors.borderLight,
        },
      ]}
      onPress={handlePress}
      onLongPress={handleLongPress}
      accessibilityRole="button"
      accessibilityLabel={`${isFolder ? 'Folder' : 'Asset'} ${asset.name}`}
      activeOpacity={0.7}
    >
      <View
        style={[
          styles.thumbContainer,
          { width: size, height: size, backgroundColor: colors.primaryMuted },
        ]}
      >
        {thumb ? (
          <Image
            source={{ uri: thumb }}
            style={styles.thumbImage}
            resizeMode="cover"
          />
        ) : (
          <Ionicons name={assetIconName(asset)} size={36} color={colors.primary} />
        )}
        {isVideo && (
          <View style={styles.playOverlay}>
            <Ionicons name="play-circle" size={30} color="#FFFFFF" />
          </View>
        )}
      </View>
      <View style={styles.cardLabel}>
        <Text
          style={[styles.cardName, { color: colors.text }]}
          numberOfLines={1}
        >
          {asset.name}
        </Text>
        {asset.match && asset.match.field !== 'title' ? (
          <Text
            style={[styles.cardMatch, { color: colors.textSecondary }]}
            numberOfLines={2}
          >
            {asset.match.snippet || (asset.match.field === 'image' ? 'Matched by the picture itself' : '')}
          </Text>
        ) : null}
      </View>
    </TouchableOpacity>
  );
});

export default function AssetsScreen({ navigation, route }: AssetsScreenProps) {
  const parentId = route.params?.parentId;
  const folderName = route.params?.folderName;
  const isRootFolder = !parentId;

  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const { colors, shadows } = useTheme();
  const insets = useSafeAreaInsets();
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const utils = trpc.useUtils();
  const isSearching = debouncedQuery.trim().length >= 2;
  const searchAssetsQuery = trpc.assets.search.useInfiniteQuery(
    { query: debouncedQuery.trim(), page_size: 200 },
    {
      enabled: isSearching,
      getNextPageParam: (lastPage, allPages) => {
        const next = lastPage.next_cursor ?? undefined;
        if (!next) {
          return undefined;
        }
        const seen = new Set(
          allPages.slice(0, -1).map((page) => page.next_cursor)
        );
        return seen.has(next) ? undefined : next;
      },
    }
  );
  const folderAssetsQuery = trpc.assets.list.useInfiniteQuery(
    { parent_id: parentId, page_size: 200 },
    {
      enabled: !isSearching,
      getNextPageParam: (lastPage, allPages) => {
        const next = lastPage.next ?? undefined;
        if (!next) {
          return undefined;
        }
        const seen = new Set(allPages.slice(0, -1).map((page) => page.next));
        return seen.has(next) ? undefined : next;
      },
    }
  );
  const activeQuery = isSearching ? searchAssetsQuery : folderAssetsQuery;
  const assets = useMemo<SearchedAsset[]>(() => {
    const pages = activeQuery.data?.pages ?? [];
    const seen = new Set<string>();
    const merged: SearchedAsset[] = [];
    for (const page of pages) {
      for (const item of (page.assets ?? []) as SearchedAsset[]) {
        if (!seen.has(item.id)) {
          seen.add(item.id);
          merged.push(item);
        }
      }
    }
    return merged;
  }, [activeQuery.data?.pages]);
  const searchTotalCount = useMemo(() => {
    if (!isSearching) {
      return null;
    }
    const pages = searchAssetsQuery.data?.pages ?? [];
    const latest = pages[pages.length - 1];
    const reported =
      typeof latest?.total_count === 'number'
        ? latest.total_count
        : typeof pages[0]?.total_count === 'number'
          ? pages[0].total_count
          : null;
    return reported !== null ? Math.max(reported, assets.length) : null;
  }, [isSearching, searchAssetsQuery.data?.pages, assets.length]);
  const isLoading = activeQuery.isLoading;
  const isRefreshing = activeQuery.isRefetching && !activeQuery.isFetchingNextPage;
  const hasNextPage = Boolean(activeQuery.hasNextPage);
  const isFetchingNextPage = Boolean(activeQuery.isFetchingNextPage);
  const fetchNextPage = activeQuery.fetchNextPage;
  const loadError = activeQuery.error
    ? activeQuery.error.message || 'Network error'
    : null;

  const handleLoadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) {
      void fetchNextPage();
    }
  }, [fetchNextPage, hasNextPage, isFetchingNextPage]);

  const deleteAsset = trpc.assets.delete.useMutation({
    onSuccess: () => {
      utils.assets.list.invalidate();
      utils.assets.search.invalidate();
    },
    onError: (e) => { Alert.alert('Error', e.message); },
  });

  const screenWidth = Dimensions.get('window').width;
  const itemSize = useMemo(() => {
    const totalGaps = GRID_GAP * (GRID_COLUMNS - 1);
    const available = screenWidth - GRID_PADDING * 2 - totalGaps;
    return Math.floor(available / GRID_COLUMNS);
  }, [screenWidth]);

  useLayoutEffect(() => {
    navigation.setOptions({
      title: folderName || 'Assets',
    });
  }, [navigation, folderName]);

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current);
      }
    };
  }, []);

  const handleSearchChange = useCallback((text: string) => {
    setSearchQuery(text);
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current);
    }
    searchTimerRef.current = setTimeout(() => {
      setDebouncedQuery(text);
    }, 300);
  }, []);

  const clearSearch = useCallback(() => {
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current);
    }
    setSearchQuery('');
    setDebouncedQuery('');
  }, []);

  const handleAssetPress = useCallback((asset: Asset) => {
    if (asset.content_type === 'folder') {
      // A tab can't push, so the folder goes on the root stack above the
      // tab bar, with a back button to the level it came from.
      navigation.dispatch(
        StackActions.push('AssetFolder', {
          parentId: asset.id,
          folderName: asset.name,
        })
      );
    } else {
      navigation.navigate('AssetViewer', { assetId: asset.id });
    }
  }, [navigation]);

  // `useMutation` returns a fresh object every render; `mutate` does not.
  const deleteAssetMutate = deleteAsset.mutate;

  const confirmDelete = useCallback((asset: Asset) => {
    Alert.alert(
      'Delete asset?',
      `This will permanently delete "${asset.name}".`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => { deleteAssetMutate({ id: asset.id }); },
        },
      ]
    );
  }, [deleteAssetMutate]);

  const handleAssetLongPress = useCallback((asset: Asset) => {
    Alert.alert(
      asset.name,
      asset.content_type,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => confirmDelete(asset),
        },
      ]
    );
  }, [confirmDelete]);

  const [isUploading, setIsUploading] = useState(false);
  const user = useAuthStore((s) => s.user);

  const getParentIdForUpload = useCallback(() => {
    return parentId ?? user?.id ?? '1';
  }, [parentId, user]);

  const doUpload = useCallback(async (uri: string, name: string, mimeType: string) => {
    setIsUploading(true);
    try {
      await apiService.uploadAsset({
        uri,
        name,
        contentType: mimeType,
        parentId: getParentIdForUpload(),
      });
      utils.assets.list.invalidate();
      utils.assets.search.invalidate();
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Upload failed';
      Alert.alert('Upload failed', msg);
    } finally {
      setIsUploading(false);
    }
  }, [getParentIdForUpload, utils]);

  const handlePickImage = useCallback(async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images', 'videos'],
      allowsMultipleSelection: false,
      quality: 1,
    });
    if (result.canceled || !result.assets[0]) {return;}
    const picked = result.assets[0];
    const name = picked.fileName ?? picked.uri.split('/').pop() ?? 'photo';
    const mimeType = picked.mimeType ?? (picked.type === 'video' ? 'video/mp4' : 'image/jpeg');
    await doUpload(picked.uri, name, mimeType);
  }, [doUpload]);

  const handlePickDocument = useCallback(async () => {
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
    });
    if (result.canceled || !result.assets[0]) {return;}
    const picked = result.assets[0];
    await doUpload(picked.uri, picked.name, picked.mimeType ?? 'application/octet-stream');
  }, [doUpload]);

  const handleUpload = useCallback(() => {
    Alert.alert('Upload', 'Choose a source', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Photo / Video', onPress: handlePickImage },
      { text: 'File', onPress: handlePickDocument },
    ]);
  }, [handlePickImage, handlePickDocument]);

  const renderAsset = useCallback(
    ({ item }: { item: SearchedAsset }) => (
      <AssetCard
        asset={item}
        size={itemSize}
        colors={colors}
        shadows={shadows}
        onPress={handleAssetPress}
        onLongPress={handleAssetLongPress}
      />
    ),
    [colors, shadows, itemSize, handleAssetPress, handleAssetLongPress]
  );

  const renderEmpty = () => {
    if (isLoading) {return null;}
    const searchActive = debouncedQuery.trim().length >= 2;
    if (loadError) {
      return (
        <ErrorState
          inline
          title="Couldn't load assets"
          message={loadError}
          onRetry={() => { void activeQuery.refetch(); }}
        />
      );
    }
    if (searchActive) {
      return (
        <EmptyState
          inline
          icon="search-outline"
          title="No results"
          message={`Nothing matches "${searchQuery.trim()}". Try a different search term.`}
        />
      );
    }
    return (
      <EmptyState
        inline
        icon="folder-open-outline"
        title={isRootFolder ? 'No assets yet' : 'This folder is empty'}
        message={
          isRootFolder
            ? 'Upload a photo or video from your phone, or run an app to generate one.'
            : 'Upload a file here, or add one from the desktop app.'
        }
        action={{ label: 'Upload', icon: 'cloud-upload-outline', onPress: () => { void handleUpload(); } }}
      />
    );
  };

  if (isLoading && assets.length === 0) {
    return <LoadingState label="Loading assets" />;
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.searchContainer, { backgroundColor: colors.background }]}>
        <View style={styles.searchRow}>
          <View
            style={[
              styles.searchBar,
              { backgroundColor: colors.inputBg, borderColor: colors.borderLight, flex: 1 },
            ]}
          >
            <Ionicons
              name="search"
              size={18}
              color={colors.textTertiary}
              style={styles.searchIcon}
            />
            <TextInput
              style={[styles.searchInput, { color: colors.text }]}
              placeholder={isRootFolder ? 'Search all assets...' : 'Search in folder...'}
              placeholderTextColor={colors.textTertiary}
              value={searchQuery}
              onChangeText={handleSearchChange}
              autoCapitalize="none"
              autoCorrect={false}
              clearButtonMode="while-editing"
              accessibilityLabel="Search assets"
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity
                onPress={clearSearch}
                accessibilityLabel="Clear search"
              >
                <Ionicons name="close-circle" size={18} color={colors.textTertiary} />
              </TouchableOpacity>
            )}
          </View>
          <TouchableOpacity
            style={[styles.uploadButton, { backgroundColor: colors.primary }]}
            onPress={handleUpload}
            disabled={isUploading}
            accessibilityRole="button"
            accessibilityLabel="Upload asset"
          >
            {isUploading ? (
              <ActivityIndicator size="small" color={colors.textOnPrimary} />
            ) : (
              <Ionicons name="cloud-upload-outline" size={20} color={colors.textOnPrimary} />
            )}
          </TouchableOpacity>
        </View>
      </View>

      <FlatList
        data={assets}
        renderItem={renderAsset}
        keyExtractor={(item) => item.id}
        numColumns={GRID_COLUMNS}
        columnWrapperStyle={styles.columnWrapper}
        contentContainerStyle={[
          styles.listContent,
          {
            paddingBottom: insets.bottom + 24,
          },
          assets.length === 0 && styles.listContentEmpty,
        ]}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => { activeQuery.refetch(); }}
            tintColor={colors.primary}
            colors={[colors.primary]}
          />
        }
        ListHeaderComponent={
          isSearching && assets.length > 0 ? (
            <Text style={[styles.listHeader, { color: colors.textSecondary }]}>
              {searchTotalCount !== null &&
              (searchTotalCount > assets.length || hasNextPage)
                ? `Showing ${assets.length} of ${searchTotalCount} results`
                : `${searchTotalCount ?? assets.length} result${(searchTotalCount ?? assets.length) === 1 ? '' : 's'}`}
            </Text>
          ) : null
        }
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.4}
        ListFooterComponent={
          isFetchingNextPage ? (
            <View style={styles.footerContainer}>
              <ActivityIndicator size="small" color={colors.primary} />
            </View>
          ) : hasNextPage ? (
            <View style={styles.footerContainer}>
              <TouchableOpacity
                style={[
                  styles.loadMoreButton,
                  { borderColor: colors.borderLight, backgroundColor: colors.cardBg },
                ]}
                onPress={handleLoadMore}
                accessibilityRole="button"
                accessibilityLabel="Load more assets"
              >
                <Text style={[styles.loadMoreText, { color: colors.primary }]}>
                  Load more
                </Text>
              </TouchableOpacity>
            </View>
          ) : null
        }
        ListEmptyComponent={renderEmpty}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  searchContainer: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  uploadButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    minHeight: 44,
  },
  searchIcon: {
    marginRight: 10,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
  listContent: {
    paddingHorizontal: GRID_PADDING,
    paddingTop: 8,
  },
  listContentEmpty: {
    flexGrow: 1,
    justifyContent: 'center',
  },
  listHeader: {
    fontSize: 13,
    marginBottom: 12,
    marginLeft: 2,
  },
  columnWrapper: {
    justifyContent: 'flex-start',
    gap: GRID_GAP,
    marginBottom: GRID_GAP,
  },
  card: {
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
  },
  thumbContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  thumbImage: {
    width: '100%',
    height: '100%',
  },
  playOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.15)',
  },
  cardLabel: {
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  cardName: {
    fontSize: 12,
    fontWeight: '500',
  },
  cardMatch: {
    fontSize: FONT_SIZE.caption,
    marginTop: SPACING.xxs,
  },
  footerContainer: {
    paddingVertical: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadMoreButton: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  loadMoreText: {
    fontSize: 14,
    fontWeight: '500',
  },
});
