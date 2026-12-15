/**
 * Asset search and browsing on a phone: shows match snippets, displays server
 * totals separately from loaded counts, and loads subsequent pages via cursor.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import AssetsScreen from '../AssetsScreen';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../../stores/AuthStore', () => ({
  useAuthStore: (select: (state: { user: null }) => unknown) => select({ user: null }),
}));
jest.mock('../../services/api', () => ({
  apiService: { resolveUrl: () => null, uploadAsset: jest.fn() },
}));

const searchPage1 = {
  assets: [
    {
      id: 'a1',
      name: 'render.png',
      content_type: 'text/plain',
      match: { field: 'prompt', snippet: 'a red fox in the snow', locator: null },
    },
    {
      id: 'a2',
      name: 'fox.txt',
      content_type: 'text/plain',
      match: { field: 'title', snippet: 'fox.txt', locator: null },
    },
  ],
  next_cursor: 'search-cursor-2',
  total_count: 5,
};

const folderPages = [
  {
    assets: [{ id: 'f1', name: 'first.png', content_type: 'text/plain' }],
    next: 'folder-cursor-2',
  },
  {
    assets: [
      { id: 'f1', name: 'first.png', content_type: 'text/plain' },
      { id: 'f2', name: 'second.png', content_type: 'text/plain' },
    ],
    next: null,
  },
];

const mockFetchNextSearch = jest.fn();
const mockFetchNextFolder = jest.fn();
let mockFolderHasNextPage = false;

jest.mock('../../trpc/client', () => ({
  trpc: {
    useUtils: () => ({ assets: { list: { invalidate: jest.fn() }, search: { invalidate: jest.fn() } } }),
    assets: {
      search: {
        useInfiniteQuery: (_input: { query: string }, opts: { enabled: boolean }) => ({
          data: opts.enabled ? { pages: [searchPage1] } : undefined,
          error: null,
          isLoading: false,
          isRefetching: false,
          isFetchingNextPage: false,
          hasNextPage: opts.enabled,
          fetchNextPage: mockFetchNextSearch,
          refetch: jest.fn(),
        }),
      },
      list: {
        useInfiniteQuery: () => ({
          data: { pages: folderPages },
          error: null,
          isLoading: false,
          isRefetching: false,
          isFetchingNextPage: false,
          hasNextPage: mockFolderHasNextPage,
          fetchNextPage: mockFetchNextFolder,
          refetch: jest.fn(),
        }),
      },
      delete: { useMutation: () => ({ mutate: jest.fn() }) },
    },
  },
}));

const navigation = { navigate: jest.fn(), setOptions: jest.fn(), dispatch: jest.fn(), push: jest.fn() };

beforeEach(() => {
  jest.clearAllMocks();
  mockFolderHasNextPage = false;
});

it('shows the matched passage, server total vs loaded count, and loads more search pages', () => {
  jest.useFakeTimers();
  render(
    <AssetsScreen
      navigation={navigation as unknown as React.ComponentProps<typeof AssetsScreen>['navigation']}
      route={{ key: 'Assets', name: 'Assets', params: {} } as unknown as React.ComponentProps<typeof AssetsScreen>['route']}
    />
  );
  fireEvent.changeText(screen.getByPlaceholderText('Search all assets...'), 'fox');
  act(() => {
    jest.runAllTimers();
  });
  expect(screen.getByText('a red fox in the snow')).toBeTruthy();
  expect(screen.getAllByText('fox.txt')).toHaveLength(1);
  expect(screen.getByText('Showing 2 of 5 results')).toBeTruthy();

  fireEvent.press(screen.getByLabelText('Load more assets'));
  expect(mockFetchNextSearch).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

it('deduplicates folder pages and triggers next-page loading when more items exist', () => {
  mockFolderHasNextPage = true;
  render(
    <AssetsScreen
      navigation={navigation as unknown as React.ComponentProps<typeof AssetsScreen>['navigation']}
      route={{ key: 'Assets', name: 'Assets', params: {} } as unknown as React.ComponentProps<typeof AssetsScreen>['route']}
    />
  );

  expect(screen.getAllByText('first.png')).toHaveLength(1);
  expect(screen.getByText('second.png')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('Load more assets'));
  expect(mockFetchNextFolder).toHaveBeenCalledTimes(1);
});
