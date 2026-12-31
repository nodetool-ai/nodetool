import React, { memo } from "react";
import Actions from "./Actions";
import { outputClassName } from "./styles";

export const BooleanRenderer: React.FC<{
  value: boolean;
}> = ({ value }) => {
  const boolStr = String(value).toUpperCase();
  return (
    <div className={outputClassName(true, "output value")}>
      <Actions copyValue={boolStr} />
      <p className="nt-output-value-text">{boolStr}</p>
    </div>
  );
};

export default memo(BooleanRenderer);
