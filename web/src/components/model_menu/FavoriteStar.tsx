import React, { useCallback, memo } from "react";
import { FavoriteButton } from "../ui_primitives";
import useModelPreferencesStore from "../../stores/ModelPreferencesStore";
import "./FavoriteStar.css";

interface FavoriteStarProps {
  provider?: string;
  id?: string;
  size?: "small" | "medium";
  stopPropagation?: boolean;
}

const FavoriteStar: React.FC<FavoriteStarProps> = memo(function FavoriteStar({
  provider = "",
  id = "",
  size = "small",
  stopPropagation = true
}) {
  // Select the flag, not the Set: `favorites` is replaced on every toggle,
  // which would re-render every star in the model list.
  const isFavorite = useModelPreferencesStore((s) =>
    s.favorites.has(`${provider}:${id}`)
  );
  const toggleFavorite = useModelPreferencesStore((s) => s.toggleFavorite);

  const handleToggle = useCallback(() => {
    toggleFavorite(provider, id);
  }, [toggleFavorite, provider, id]);

  return (
    <span
      className="favorite-star nt-web-favorite-star-06e0cf-wrapper-styles"
     
      style={{
        opacity: isFavorite ? 1 : undefined
      }}
    >
      <FavoriteButton
        isFavorite={isFavorite}
        onToggle={handleToggle}
        variant="star"
        buttonSize={size}
        addTooltip="Favorite"
        removeTooltip="Unfavorite"
        stopPropagation={stopPropagation}
      />
    </span>
  );
});

FavoriteStar.displayName = "FavoriteStar";

export default FavoriteStar;
