import React, { useEffect, useState, useCallback, memo, type CSSProperties } from "react";
import { DATA_TYPES } from "../config/data_types";
import "./Logo.css";

const randomDatatype = () => {
  return DATA_TYPES[Math.floor(Math.random() * DATA_TYPES.length)];
};

type LogoProps = {
  width: string;
  height: string;
  fontSize: string;
  borderRadius: string;
  small: boolean;
  singleLine?: boolean;
  enableText?: boolean;
  onClick?: () => void;
};

const Logo = memo(function Logo({
  width,
  height,
  fontSize,
  borderRadius,
  small,
  singleLine,
  enableText = false,
  onClick
}: LogoProps) {
  const [rdt, setRdt] = useState(randomDatatype());
  const [hoverColor, setHoverColor] = useState(rdt.color);
  const [textColor, setTextColor] = useState(rdt.textColor);
  const [opacity, setOpacity] = useState(0);

  const handleMouseEnter = useCallback(() => {
    setRdt(randomDatatype());
    setHoverColor(rdt.color);
    setTextColor(rdt.textColor);
  }, [rdt]);

  useEffect(() => {
    setOpacity(1);
  }, []);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (onClick && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        onClick();
      }
    },
    [onClick]
  );

  const logoStyle = {
    "--nt-logo-width": width,
    "--nt-logo-height": height,
    "--nt-logo-font-size": fontSize,
    "--nt-logo-radius": borderRadius,
    "--nt-logo-hover-bg": hoverColor,
    "--nt-logo-hover-color": textColor,
    "--nt-logo-opacity": opacity
  } as CSSProperties;

  return (
    <div
      className="nodetool-logo"
      data-small={small ? "true" : undefined}
      data-clickable={onClick ? "true" : undefined}
      onClick={onClick}
      onKeyDown={onClick ? handleKeyDown : undefined}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
      style={logoStyle}
    >
      {small && (
        <img className="logo-image" src="/nodetool_icon.png" alt="NodeTool" />
      )}
      {enableText && (
        <div className="nt" onMouseEnter={handleMouseEnter} aria-hidden="true">
          <div className="nodetool" aria-hidden="true">
            {!singleLine && (
              <>
                {"NODE"}
                <br />
                {"TOOL"}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default Logo;
