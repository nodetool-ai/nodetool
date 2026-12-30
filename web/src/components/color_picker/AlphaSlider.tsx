import React, { useRef, useEffect, useCallback, memo } from "react";
import "./AlphaSlider.css";

interface AlphaSliderProps {
  color: string; // hex color without alpha
  alpha: number; // 0-1
  onChange: (alpha: number) => void;
  orientation?: "horizontal" | "vertical";
}

const AlphaSlider: React.FC<AlphaSliderProps> = memo(({
  color,
  alpha,
  onChange,
  orientation = "horizontal"
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const updateAlpha = useCallback(
    (clientX: number, clientY: number) => {
      const container = containerRef.current;
      if (!container) { return; }

      const rect = container.getBoundingClientRect();

      let percentage: number;
      if (orientation === "horizontal") {
        percentage = (clientX - rect.left) / rect.width;
      } else {
        percentage = 1 - (clientY - rect.top) / rect.height;
      }

      const newAlpha = Math.max(0, Math.min(1, percentage));
      onChange(Math.round(newAlpha * 100) / 100);
    },
    [onChange, orientation]
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      isDragging.current = true;
      updateAlpha(e.clientX, e.clientY);
    },
    [updateAlpha]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isDragging.current) { return; }
      updateAlpha(e.clientX, e.clientY);
    },
    [updateAlpha]
  );

  const handleMouseUp = useCallback(() => {
    isDragging.current = false;
  }, []);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      isDragging.current = true;
      const touch = e.touches[0];
      updateAlpha(touch.clientX, touch.clientY);
    },
    [updateAlpha]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!isDragging.current) { return; }
      const touch = e.touches[0];
      updateAlpha(touch.clientX, touch.clientY);
    },
    [updateAlpha]
  );

  useEffect(() => {
    const handleGlobalMouseUp = () => {
      isDragging.current = false;
    };

    window.addEventListener("mouseup", handleGlobalMouseUp);
    window.addEventListener("touchend", handleGlobalMouseUp);

    return () => {
      window.removeEventListener("mouseup", handleGlobalMouseUp);
      window.removeEventListener("touchend", handleGlobalMouseUp);
    };
  }, []);

  const cursorPosition = orientation === "horizontal"
    ? `${alpha * 100}%`
    : `${(1 - alpha) * 100}%`;

  const gradientStyle = orientation === "horizontal"
    ? {
        background: `linear-gradient(to right, transparent, ${color})`
      }
    : {
        background: `linear-gradient(to top, transparent, ${color})`
      };

  const cursorStyle = orientation === "horizontal"
    ? { left: cursorPosition, backgroundColor: color }
    : { top: cursorPosition, backgroundColor: color };

  return (
    <div
      ref={containerRef}
      className={`nt-alpha-slider nt-alpha-slider--${orientation}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleMouseUp}
    >
      <div className="alpha-gradient" style={gradientStyle} />
      <div className="alpha-cursor" style={cursorStyle} />
    </div>
  );
});

AlphaSlider.displayName = 'AlphaSlider';

export default AlphaSlider;
