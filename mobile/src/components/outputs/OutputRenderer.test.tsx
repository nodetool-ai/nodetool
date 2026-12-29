import React from 'react';
import { Image, Linking } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { OutputRenderer } from './OutputRenderer';
import { useResolvedMediaUri } from '../../hooks/useResolvedMediaUri';

jest.mock('../../hooks/useResolvedMediaUri', () => ({
  useResolvedMediaUri: jest.fn(),
}));

const mockedResolveMediaUri = jest.mocked(useResolvedMediaUri);

describe('OutputRenderer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedResolveMediaUri.mockReturnValue(null);
  });

  describe('asset:// image loading guard', () => {
    it('renders a placeholder instead of corrupt base64 while an asset:// image is resolving', () => {
      mockedResolveMediaUri.mockReturnValue(null);

      const { UNSAFE_queryAllByType } = render(
        <OutputRenderer value={{ type: 'image', uri: 'asset://abc123.png' }} />
      );

      expect(UNSAFE_queryAllByType(Image)).toHaveLength(0);
      expect(screen.getByText('[Image Output]')).toBeTruthy();
    });

    it('renders the image once the asset:// URI resolves', () => {
      mockedResolveMediaUri.mockReturnValue('https://cdn.example.com/abc123.png');

      const { UNSAFE_getByType } = render(
        <OutputRenderer value={{ type: 'image', uri: 'asset://abc123.png' }} />
      );

      expect(UNSAFE_getByType(Image).props.source).toEqual({
        uri: 'https://cdn.example.com/abc123.png',
      });
    });
  });

  describe('Linking.openURL scheme validation', () => {
    it('opens http and https URLs for html and document outputs', () => {
      const openSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      try {
        mockedResolveMediaUri.mockReturnValue('https://example.com/report.html');
        render(<OutputRenderer value={{ type: 'html', uri: 'https://example.com/report.html' }} />);
        fireEvent.press(screen.getByText('Open HTML content'));
        expect(openSpy).toHaveBeenCalledWith('https://example.com/report.html');

        mockedResolveMediaUri.mockReturnValue('http://localhost:7777/doc.pdf');
        render(<OutputRenderer value={{ type: 'document', uri: 'http://localhost:7777/doc.pdf' }} />);
        fireEvent.press(screen.getByText('Open document'));
        expect(openSpy).toHaveBeenCalledWith('http://localhost:7777/doc.pdf');
      } finally {
        openSpy.mockRestore();
      }
    });

    it('refuses non-http(s) URLs such as javascript: and file: for html and document outputs', () => {
      const openSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
      try {
        for (const unsafeUri of [
          'javascript:alert(1)',
          'file:///etc/passwd',
          'tel:911',
          'data:text/html,<script>alert(1)</script>',
        ]) {
          mockedResolveMediaUri.mockReturnValue(unsafeUri);
          const htmlView = render(<OutputRenderer value={{ type: 'html', uri: unsafeUri }} />);
          expect(htmlView.queryByText('Open HTML content')).toBeNull();
          expect(htmlView.getByText('[HTML Output]')).toBeTruthy();

          const docView = render(<OutputRenderer value={{ type: 'document', uri: unsafeUri }} />);
          expect(docView.queryByText('Open document')).toBeNull();
        }
        expect(openSpy).not.toHaveBeenCalled();
      } finally {
        openSpy.mockRestore();
      }
    });
  });

  describe('dataframe table rendering', () => {
    it('aligns reordered and sparse object rows by column headers and survives null rows', () => {
      render(
        <OutputRenderer
          value={{
            type: 'dataframe',
            columns: [{ name: 'name' }, { name: 'score' }, { name: 'note' }],
            data: [
              { score: 95, name: 'Alice' },
              null,
              undefined,
              { note: 'ok', name: 'Bob', extra: 'ignored' },
            ],
          }}
        />
      );

      expect(screen.getByText('name')).toBeTruthy();
      expect(screen.getByText('score')).toBeTruthy();
      expect(screen.getByText('note')).toBeTruthy();
      expect(screen.getByText('Alice')).toBeTruthy();
      expect(screen.getByText('95')).toBeTruthy();
      expect(screen.getByText('Bob')).toBeTruthy();
      expect(screen.getByText('ok')).toBeTruthy();
    });
  });

  describe('array-of-objects table rendering', () => {
    it('survives null and undefined elements in object arrays', () => {
      render(
        <OutputRenderer
          value={[
            { id: 1, title: 'First' },
            null,
            undefined,
            { id: 2, title: 'Second' },
          ]}
        />
      );

      expect(screen.getByText('First')).toBeTruthy();
      expect(screen.getByText('Second')).toBeTruthy();
    });
  });
});
