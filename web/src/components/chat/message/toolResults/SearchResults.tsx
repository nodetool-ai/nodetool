import React from "react";
import {
  BORDER_RADIUS,
  FlexColumn,
  FlexRow,
  ResponsiveImage,
  Text
} from "../../../ui_primitives";
import type { SearchResultItem } from "./parseSearchResults";
import "./SearchResults.css";

/** Edge of the preview an image search result renders, in px. */
const THUMBNAIL_SIZE = 56;

interface SearchResultsProps {
  items: SearchResultItem[];
}

const SearchResultsBase: React.FC<SearchResultsProps> = ({ items }) => (
  <FlexColumn gap={1} className="tool-search-results">
    {items.map((item, index) => (
      <FlexRow
        key={`${index}-${item.url ?? item.title}`}
        gap={1}
        align="flex-start"
        className="tool-search-result nt-web-search-results-ecfd98-sx-1"
       
      >
        <Text
          component="span"
          size="small"
          className="tool-search-index nt-web-search-results-ecfd98-sx-2"
         
        >
          {String(index + 1).padStart(2, "0")}
        </Text>
        {item.imageUrl && (
          <ResponsiveImage
            locator={item.imageUrl}
            alt={item.title}
            aspectRatio="1/1"
            fit="cover"
            borderRadius={BORDER_RADIUS.sm}
            className="tool-search-thumbnail nt-web-search-results-ecfd98-sx-3"
            sx={{ width: THUMBNAIL_SIZE }}
          />
        )}
        <FlexColumn gap={0.5} className="nt-web-search-results-ecfd98-sx-4">
          <FlexRow gap={1} justify="space-between" align="baseline" className="nt-web-search-results-ecfd98-sx-1">
            {item.url ? (
              <Text
                component="a"
                size="small"
                weight={500}
                truncate
                className="tool-search-title nt-web-search-results-ecfd98-sx-5"
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
               
              >
                {item.title}
              </Text>
            ) : (
              <Text
                component="span"
                size="small"
                weight={500}
                truncate
                className="tool-search-title nt-web-search-results-ecfd98-sx-6"
               
              >
                {item.title}
              </Text>
            )}
            {item.source && (
              <Text
                component="span"
                size="small"
                truncate
                className="tool-search-source nt-web-search-results-ecfd98-sx-7"
               
              >
                {item.source}
              </Text>
            )}
          </FlexRow>
          {item.snippet && (
            <Text
              component="span"
              size="small"
              className="tool-search-snippet nt-web-search-results-ecfd98-sx-8"
             
            >
              {item.snippet}
            </Text>
          )}
        </FlexColumn>
      </FlexRow>
    ))}
  </FlexColumn>
);

export const SearchResults = React.memo(SearchResultsBase);
SearchResults.displayName = "SearchResults";
