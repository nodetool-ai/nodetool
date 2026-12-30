import React, { useRef, useEffect, useCallback, memo } from "react";
import { hsbToRgb, rgbToHex } from "../../utils/colorConversion";
import "./HueSlider.css";

interface HueSliderProps {
  hue: number; // 0-360
  onChange: (hue: number) => void;
  orientation?: "horizontal" | "vertical";
}

const HueSlider = memo(function HueSlider({
  hue,
  onChange,
  orientation = "horizontal"
}: HueSliderProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const isDragging = useRef(false);

  const drawGradient = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) { return; }

    const ctx = canvas.getContext("2d");
    if (!ctx) { return; }

    const width = canvas.width;
    const height = canvas.height;

    ctx.clearRect(0, 0, width, height);

    const gradient = orientation === "horizontal"
      ? ctx.createLinearGradient(0, 0, width, 0)
      : ctx.createLinearGradient(0, 0, 0, height);

    for (let i = 0; i <= 360; i += 60) {
      const rgb = hsbToRgb({ h: i, s: 100, b: 100 });
      const color = rgbToHex(rgb);
      gradient.addColorStop(i / 360, color);
    }

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }, [orientation]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) { return; }

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * window.devicePixelRatio;
    canvas.height = rect.height * window.devicePixelRatio;

    drawGradient();
  }, [orientation, drawGradient]);

  useEffect(() => {
    const handleResize = () => {
      const canvas = canvasRef.current;
      if (!canvas) { return; }

      const rect = canvas.getBoundingClientRect();
      canvas.width = rect.width * window.devicePixelRatio;
      canvas.height = rect.height * window.devicePixelRatio;

      drawGradient();
    };

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [drawGradient]);

  const updateHue = useCallback(
    (clientX: number, clientY: number) => {
      const container = containerRef.current;
      if (!container) { return; }

      const rect = container.getBoundingClientRect();
      
      let percentage: number;
      if (orientation === "horizontal") {
        percentage = (clientX - rect.left) / rect.width;
      } else {
        percentage = (clientY - rect.top) / rect.height;
      }

      percentage = Math.max(0, Math.min(1, percentage));
      const newHue = Math.round(percentage * 360);

      onChange(newHue);
    },
    [onChange, orientation]
  );

  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      isDragging.current = true;
      updateHue(e.clientX, e.clientY);
    },
    [updateHue]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isDragging.current) { return; }
      updateHue(e.clientX, e.clientY);
    },
    [updateHue]
  );

  const handleMouseUp = useCallback(() => {
    isDragging.current = false;
  }, []);

  const handleTouchStart = useCallback(
    (e: React.TouchEvent) => {
      isDragging.current = true;
      const touch = e.touches[0];
      updateHue(touch.clientX, touch.clientY);
    },
    [updateHue]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!isDragging.current) { return; }
      const touch = e.touches[0];
      updateHue(touch.clientX, touch.clientY);
    },
    [updateHue]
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

  const cursorPosition = `${(hue / 360) * 100}%`;

  const cursorRgb = hsbToRgb({ h: hue, s: 100, b: 100 });
  const cursorColor = rgbToHex(cursorRgb);

  const cursorStyle = orientation === "horizontal"
    ? { left: cursorPosition, backgroundColor: cursorColor }
    : { top: cursorPosition, backgroundColor: cursorColor };

  return (
    <div
      ref={containerRef}
      className={`nt-hue-slider nt-hue-slider--${orientation}`}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
      onMouseLeave={handleMouseUp}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleMouseUp}
    >
      <canvas ref={canvasRef} className="hue-canvas" />
      <div className="hue-cursor" style={cursorStyle} />
    </div>
  );
});

export default HueSlider;
